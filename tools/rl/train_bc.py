from __future__ import annotations

import argparse
import json
import os
import random
import time
from typing import Dict, List

import numpy as np
import torch
import torch.nn.functional as F

from policy import CardWarsPolicy, PolicyConfig, collate_batch, scatter_logits


def load_jsonl_file(path: str) -> List[Dict]:
    records: List[Dict] = []
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            if int(rec["cands"]["count"]) >= 2:
                records.append(rec)
    return records


def list_shards(data_path: str) -> List[str]:
    if os.path.isdir(data_path):
        shards = [
            os.path.join(data_path, fn)
            for fn in sorted(os.listdir(data_path))
            if fn.endswith(".jsonl") and not fn.endswith(".tmp")
        ]
        if not shards:
            raise RuntimeError(f"No .jsonl shards found in {data_path}")
        return shards
    if os.path.isfile(data_path):
        return [data_path]
    raise RuntimeError(f"BC data path does not exist: {data_path}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--features", required=True)
    ap.add_argument("--data", required=True, help="Single .jsonl file OR directory of bc_shard_*.jsonl")
    ap.add_argument("--out", required=True)
    ap.add_argument("--resume", default="", help="Optional checkpoint to warm-continue (e.g. Stage 3 distill)")
    ap.add_argument("--epochs", type=int, default=5)
    ap.add_argument("--batch-size", type=int, default=128)
    ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()

    random.seed(args.seed)
    np.random.seed(args.seed)
    torch.manual_seed(args.seed)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"BC training on device={device} ({torch.cuda.get_device_name(0) if device.type == 'cuda' else 'CPU'})")

    with open(args.features, "r", encoding="utf-8") as f:
        feat_meta = json.load(f)

    cfg = PolicyConfig(
        vocab_size=int(feat_meta["vocabSize"]),
        card_raw_dim=int(feat_meta["cardRawDim"]),
    )
    card_raw = np.asarray(feat_meta["features"], dtype=np.float32)
    model = CardWarsPolicy(cfg, card_raw).to(device)
    if args.resume and os.path.exists(args.resume):
        ckpt = torch.load(args.resume, map_location=device, weights_only=False)
        model.load_state_dict(ckpt["model_state"])
        print(f"Warm-resumed BC/distill from {args.resume}")

    param_count = sum(p.numel() for p in model.parameters() if p.requires_grad)
    shards = list_shards(args.data)
    print(f"Model params: {param_count:,} (vocabHash={feat_meta['vocabHash']}) | shards={len(shards)}")

    # Reserve a fixed validation subset without loading all shards into RAM at once.
    single_file_train: List[Dict] | None = None
    if len(shards) == 1:
        all_recs = load_jsonl_file(shards[0])
        if not all_recs:
            raise RuntimeError(f"No BC records loaded from {shards[0]}")
        random.shuffle(all_recs)
        val_n = max(1, min(len(all_recs) // 10, 500))
        val_data = all_recs[:val_n]
        single_file_train = all_recs[val_n:] if len(all_recs) > val_n else all_recs
        train_shards: List[str] = []
        print(f"Single-file mode: train={len(single_file_train)}, val={len(val_data)}")
    else:
        val_recs = load_jsonl_file(shards[-1])
        random.shuffle(val_recs)
        val_n = max(1, min(len(val_recs) // 4, 500))
        val_data = val_recs[:val_n]
        train_shards = list(shards[:-1])
        print(
            f"Sharded streaming mode: train_shards={len(train_shards)}, val={len(val_data)} "
            f"(from {os.path.basename(shards[-1])})"
        )

    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, args.epochs))

    t0 = time.time()
    metrics_log: List[Dict] = []
    total_records_seen = 0

    def train_chunk_list(recs: List[Dict]) -> tuple[float, float, int, int]:
        pi_sum = 0.0
        v_sum = 0.0
        correct = 0
        seen = 0
        random.shuffle(recs)
        for start in range(0, len(recs), args.batch_size):
            chunk = recs[start : start + args.batch_size]
            batch = collate_batch(chunk, device)
            h2, val, slot_vecs, card_table = model.encode_states(
                batch["slot_card_ids"],
                batch["slot_dyn"],
                batch["global_feats"],
                batch["pool_my"],
                batch["pool_opp"],
                batch["pool_cast"],
            )
            flat_logits = model.score_candidates_flat(
                h2,
                slot_vecs,
                card_table,
                batch["cand_batch_idx"],
                batch["cand_card_ids"],
                batch["cand_target_card_ids"],
                batch["cand_slot_ids"],
                batch["cand_target_slot_ids"],
                batch["cand_feats"],
            )
            padded, _ = scatter_logits(
                flat_logits,
                batch["cand_batch_idx"],
                batch["cand_local_idx"],
                batch["batch_size"],
                batch["max_k"],
            )
            tgt_t = torch.tensor([int(it["teacherIdx"]) for it in chunk], dtype=torch.long, device=device)
            pi_loss = F.cross_entropy(padded, tgt_t)
            correct += int((padded.argmax(dim=1) == tgt_t).sum().item())
            outcomes = torch.tensor([float(it["outcome"]) for it in chunk], dtype=torch.float32, device=device)
            v_loss = F.mse_loss(val, outcomes)
            loss = pi_loss + 0.5 * v_loss

            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()

            n = len(chunk)
            pi_sum += float(pi_loss.item()) * n
            v_sum += float(v_loss.item()) * n
            seen += n
        return pi_sum, v_sum, correct, seen

    for ep in range(1, args.epochs + 1):
        model.train()
        total_pi_loss = 0.0
        total_v_loss = 0.0
        total_correct = 0
        total_seen = 0

        if single_file_train is not None:
            pi_s, v_s, c_s, n_s = train_chunk_list(single_file_train)
            total_pi_loss += pi_s
            total_v_loss += v_s
            total_correct += c_s
            total_seen += n_s
        else:
            order = list(train_shards)
            random.shuffle(order)
            for sp in order:
                shard_recs = load_jsonl_file(sp)
                if not shard_recs:
                    continue
                pi_s, v_s, c_s, n_s = train_chunk_list(shard_recs)
                total_pi_loss += pi_s
                total_v_loss += v_s
                total_correct += c_s
                total_seen += n_s
                del shard_recs

        total_records_seen = total_seen
        sched.step()

        model.eval()
        val_correct = 0
        val_pi_sum = 0.0
        val_v_sum = 0.0
        with torch.no_grad():
            for start in range(0, len(val_data), args.batch_size):
                chunk = val_data[start : start + args.batch_size]
                batch = collate_batch(chunk, device)
                h2, val, slot_vecs, card_table = model.encode_states(
                    batch["slot_card_ids"],
                    batch["slot_dyn"],
                    batch["global_feats"],
                    batch["pool_my"],
                    batch["pool_opp"],
                    batch["pool_cast"],
                )
                flat_logits = model.score_candidates_flat(
                    h2,
                    slot_vecs,
                    card_table,
                    batch["cand_batch_idx"],
                    batch["cand_card_ids"],
                    batch["cand_target_card_ids"],
                    batch["cand_slot_ids"],
                    batch["cand_target_slot_ids"],
                    batch["cand_feats"],
                )
                padded, _ = scatter_logits(
                    flat_logits,
                    batch["cand_batch_idx"],
                    batch["cand_local_idx"],
                    batch["batch_size"],
                    batch["max_k"],
                )
                tgt_t = torch.tensor([int(it["teacherIdx"]) for it in chunk], dtype=torch.long, device=device)
                val_pi_sum += float(F.cross_entropy(padded, tgt_t, reduction="sum").item())
                val_correct += int((padded.argmax(dim=1) == tgt_t).sum().item())
                outcomes = torch.tensor([float(it["outcome"]) for it in chunk], dtype=torch.float32, device=device)
                val_v_sum += float(F.mse_loss(val, outcomes, reduction="sum").item())

        row = {
            "epoch": ep,
            "train_pi": total_pi_loss / max(1, total_seen),
            "train_v": total_v_loss / max(1, total_seen),
            "train_acc": total_correct / max(1, total_seen),
            "val_pi": val_pi_sum / max(1, len(val_data)),
            "val_v": val_v_sum / max(1, len(val_data)),
            "val_acc": val_correct / max(1, len(val_data)),
            "samples": total_seen,
            "elapsed_s": time.time() - t0,
        }
        metrics_log.append(row)
        print(
            f"Epoch {ep}/{args.epochs} | train pi={row['train_pi']:.4f} v={row['train_v']:.4f} "
            f"acc={100*row['train_acc']:.1f}% | val pi={row['val_pi']:.4f} "
            f"v={row['val_v']:.4f} acc={100*row['val_acc']:.1f}% | {row['elapsed_s']:.1f}s"
        )

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    torch.save(
        {
            "cfg": cfg.__dict__,
            "vocabHash": feat_meta["vocabHash"],
            "model_state": model.state_dict(),
            "bc_epochs": args.epochs,
            "bc_records": total_records_seen,
        },
        args.out,
    )
    with open(args.out + ".metrics.json", "w", encoding="utf-8") as mf:
        json.dump(metrics_log, mf, indent=2)
    print(f"Saved BC checkpoint to {args.out}")


if __name__ == "__main__":
    main()
