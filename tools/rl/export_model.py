from __future__ import annotations

import argparse
import base64
import json
import os
from typing import Dict, List

import numpy as np
import torch

from policy import CardWarsPolicy, PolicyConfig, POLICY_SPEC_VERSION, collate_batch


def b64_f32(arr: np.ndarray) -> str:
    return base64.b64encode(np.asarray(arr, dtype="<f4").tobytes()).decode("ascii")


def quantize_row_int8(arr: np.ndarray) -> Dict:
    mat = np.asarray(arr, dtype=np.float32)
    assert mat.ndim == 2
    rows, cols = mat.shape
    max_abs = np.max(np.abs(mat), axis=1)
    scales = np.where(max_abs > 1e-12, max_abs / 127.0, 1e-8).astype(np.float32)
    q = np.clip(np.round(mat / scales[:, None]), -127, 127).astype(np.int8)
    return {
        "shape": [int(rows), int(cols)],
        "scales": b64_f32(scales),
        "data": base64.b64encode(q.tobytes()).decode("ascii"),
    }


def dequantize_row_int8(qobj: Dict) -> np.ndarray:
    rows, cols = qobj["shape"]
    scales = np.frombuffer(base64.b64decode(qobj["scales"]), dtype="<f4").reshape(rows, 1)
    q = np.frombuffer(base64.b64decode(qobj["data"]), dtype=np.int8).reshape(rows, cols)
    return (q.astype(np.float32) * scales).astype(np.float32)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--features", required=True)
    ap.add_argument("--ckpt", required=True)
    ap.add_argument("--out-model", required=True)
    ap.add_argument("--bc-data", required=True)
    ap.add_argument("--out-parity", required=True)
    ap.add_argument("--samples", type=int, default=10)
    args = ap.parse_args()

    with open(args.features, "r", encoding="utf-8") as f:
        feat_meta = json.load(f)

    ckpt = torch.load(args.ckpt, map_location="cpu", weights_only=False)
    cfg = PolicyConfig(**ckpt["cfg"])
    card_raw = np.asarray(feat_meta["features"], dtype=np.float32)
    model = CardWarsPolicy(cfg, card_raw)
    model.load_state_dict(ckpt["model_state"])
    model.eval()

    with torch.no_grad():
        card_table = model.get_card_table().numpy()

    exported = {
        "version": 1,
        "specVersion": POLICY_SPEC_VERSION,
        "vocabHash": feat_meta["vocabHash"],
        "vocabSize": cfg.vocab_size,
        "dims": {
            "cardDim": cfg.card_dim,
            "slotDim": cfg.slot_dim,
            "hidden": cfg.hidden,
            "candHidden": cfg.cand_hidden,
            "valHidden": cfg.val_hidden,
            "numSlots": cfg.num_slots,
            "slotDynDim": cfg.slot_dyn_dim,
            "globalDim": cfg.global_dim,
            "candDim": cfg.cand_dim,
        },
        "cardTable": quantize_row_int8(card_table),
        "slotW": quantize_row_int8(model.slot_enc.weight.detach().numpy()),
        "slotB": b64_f32(model.slot_enc.bias.detach().numpy()),
        "trunk1W": quantize_row_int8(model.trunk_fc1.weight.detach().numpy()),
        "trunk1B": b64_f32(model.trunk_fc1.bias.detach().numpy()),
        "ln1W": b64_f32(model.ln1.weight.detach().numpy()),
        "ln1B": b64_f32(model.ln1.bias.detach().numpy()),
        "trunk2W": quantize_row_int8(model.trunk_fc2.weight.detach().numpy()),
        "trunk2B": b64_f32(model.trunk_fc2.bias.detach().numpy()),
        "ln2W": b64_f32(model.ln2.weight.detach().numpy()),
        "ln2B": b64_f32(model.ln2.bias.detach().numpy()),
        "val1W": quantize_row_int8(model.val_fc1.weight.detach().numpy()),
        "val1B": b64_f32(model.val_fc1.bias.detach().numpy()),
        "val2W": quantize_row_int8(model.val_fc2.weight.detach().numpy()),
        "val2B": b64_f32(model.val_fc2.bias.detach().numpy()),
        "candStateW": quantize_row_int8(model.cand_fc1_state.weight.detach().numpy()),
        "candB1": b64_f32(model.cand_fc1_state.bias.detach().numpy()),
        "candActW": quantize_row_int8(model.cand_fc1_act.weight.detach().numpy()),
        "cand2W": quantize_row_int8(model.cand_fc2.weight.detach().numpy()),
        "candB2": b64_f32(model.cand_fc2.bias.detach().numpy()),
    }

    os.makedirs(os.path.dirname(args.out_model), exist_ok=True)
    with open(args.out_model, "w", encoding="utf-8") as f:
        json.dump(exported, f, separators=(",", ":"))
    size_kb = os.path.getsize(args.out_model) / 1024.0
    print(f"Exported quantized int8 model: {args.out_model} ({size_kb:.1f} KB raw)")

    # Build a dequantized-weight PyTorch reference model to check exact TS math parity.
    deq_model = CardWarsPolicy(cfg, card_raw)
    deq_model.load_state_dict(ckpt["model_state"])
    with torch.no_grad():
        deq_card_table = torch.from_numpy(dequantize_row_int8(exported["cardTable"]))
        deq_model.slot_enc.weight.copy_(torch.from_numpy(dequantize_row_int8(exported["slotW"])))
        deq_model.trunk_fc1.weight.copy_(torch.from_numpy(dequantize_row_int8(exported["trunk1W"])))
        deq_model.trunk_fc2.weight.copy_(torch.from_numpy(dequantize_row_int8(exported["trunk2W"])))
        deq_model.val_fc1.weight.copy_(torch.from_numpy(dequantize_row_int8(exported["val1W"])))
        deq_model.val_fc2.weight.copy_(torch.from_numpy(dequantize_row_int8(exported["val2W"])))
        deq_model.cand_fc1_state.weight.copy_(torch.from_numpy(dequantize_row_int8(exported["candStateW"])))
        deq_model.cand_fc1_act.weight.copy_(torch.from_numpy(dequantize_row_int8(exported["candActW"])))
        deq_model.cand_fc2.weight.copy_(torch.from_numpy(dequantize_row_int8(exported["cand2W"])))
    deq_model.eval()

    records: List[Dict] = []
    with open(args.bc_data, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            if int(rec["cands"]["count"]) >= 2:
                records.append(rec)
            if len(records) >= args.samples:
                break

    batch = collate_batch(records, torch.device("cpu"))
    with torch.no_grad():
        h2_f, val_f, sv_f, ct_f = model.encode_states(
            batch["slot_card_ids"], batch["slot_dyn"], batch["global_feats"],
            batch["pool_my"], batch["pool_opp"], batch["pool_cast"],
        )
        log_f = model.score_candidates_flat(
            h2_f, sv_f, ct_f, batch["cand_batch_idx"], batch["cand_card_ids"],
            batch["cand_target_card_ids"], batch["cand_slot_ids"], batch["cand_target_slot_ids"],
            batch["cand_feats"],
        )
        h2_q, val_q, sv_q, ct_q = deq_model.encode_states(
            batch["slot_card_ids"], batch["slot_dyn"], batch["global_feats"],
            batch["pool_my"], batch["pool_opp"], batch["pool_cast"],
            card_table=deq_card_table,
        )
        log_q = deq_model.score_candidates_flat(
            h2_q, sv_q, ct_q, batch["cand_batch_idx"], batch["cand_card_ids"],
            batch["cand_target_card_ids"], batch["cand_slot_ids"], batch["cand_target_slot_ids"],
            batch["cand_feats"],
        )

    parity_samples = []
    offsets = batch["offsets"]
    for i, rec in enumerate(records):
        s0, s1 = offsets[i], offsets[i + 1]
        parity_samples.append({
            "obs": rec["obs"],
            "cands": rec["cands"],
            "ptFloatLogits": log_f[s0:s1].tolist(),
            "ptFloatValue": float(val_f[i].item()),
            "ptInt8Logits": log_q[s0:s1].tolist(),
            "ptInt8Value": float(val_q[i].item()),
        })

    os.makedirs(os.path.dirname(args.out_parity), exist_ok=True)
    with open(args.out_parity, "w", encoding="utf-8") as f:
        json.dump(parity_samples, f)
    print(f"Exported parity samples ({len(parity_samples)}): {args.out_parity}")


if __name__ == "__main__":
    main()
