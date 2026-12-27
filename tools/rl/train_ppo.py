from __future__ import annotations

import argparse
import json
import math
import os
import random
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Dict, List, Tuple

import numpy as np
import torch
import torch.nn.functional as F

from policy import CardWarsPolicy, PolicyConfig, collate_batch, scatter_logits
from worker_client import NodeWorker, ensure_worker_bundle


def elo_from_winrate(wr: float) -> float:
    clamped = max(0.01, min(0.99, wr))
    return 400.0 * math.log10(clamped / (1.0 - clamped))


def infer_actions(
    model: CardWarsPolicy,
    obs_list: List[Dict],
    device: torch.device,
    greedy: bool = False,
) -> Tuple[List[int], List[float], List[float]]:
    if not obs_list:
        return [], [], []
    model.eval()
    with torch.no_grad():
        batch = collate_batch(obs_list, device)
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
        log_p = F.log_softmax(padded, dim=1)
        if greedy:
            act_t = padded.argmax(dim=1)
        else:
            probs = log_p.exp()
            act_t = torch.multinomial(probs, 1).squeeze(-1)
        arange_b = torch.arange(batch["batch_size"], device=device)
        chosen_lp = log_p[arange_b, act_t]
        actions = act_t.cpu().tolist()
        logprobs = chosen_lp.cpu().tolist()
        values = val.cpu().tolist()
    return actions, logprobs, values


def eval_against(
    repo_root: str,
    model: CardWarsPolicy,
    device: torch.device,
    decks_path: str,
    num_decks: int,
    mode: str,
    num_games: int,
    port: int,
    seed: int,
) -> Dict:
    # Enforce even count for exact mirrored seat+deck-swapped pairs.
    even_games = max(2, (num_games // 2) * 2)
    pairs = even_games // 2
    slots = min(12, even_games)
    if slots % 2 != 0:
        slots -= 1
    w = NodeWorker(repo_root, port, slots, seed, decks_path, deck_mode="pool", skip_build=True)
    try:
        modes = [mode] * slots
        sides: List[str] = []
        seeds: List[int] = []
        deck_pairs: List[List[int]] = []
        for i in range(slots // 2):
            d_a = (i * 7 + seed) % num_decks
            d_b = (i * 13 + seed + 3) % num_decks
            if d_b == d_a:
                d_b = (d_a + 1) % num_decks
            pair_seed = seed + i * 1009
            sides.extend(["p1", "p2"])
            seeds.extend([pair_seed, pair_seed])
            deck_pairs.extend([[d_a, d_b], [d_b, d_a]])

        resp = w.call({
            "op": "reset",
            "slotModes": modes,
            "controlledSides": sides,
            "seeds": seeds,
            "deckPairs": deck_pairs,
        })
        pending = resp["observations"]
        wins = losses = draws = capped = 0
        done_games = 0
        while done_games < even_games and pending:
            acts, _, _ = infer_actions(model, pending, device, greedy=True)
            step_acts = [{"slotId": ob["slotId"], "actionIdx": a} for ob, a in zip(pending, acts)]
            resp = w.call({"op": "step", "actions": step_acts})
            for cg in resp["completed"]:
                if done_games >= even_games:
                    break
                out = cg["p1Outcome"] if cg["controlledSide"] == "p1" else cg["p2Outcome"]
                if out > 0:
                    wins += 1
                elif out < 0:
                    losses += 1
                else:
                    draws += 1
                if cg["capped"]:
                    capped += 1
                done_games += 1
            pending = resp["observations"]
        st = w.call({"op": "stats"})
        wr = (wins + 0.5 * draws) / max(1, done_games)
        return {
            "mode": mode,
            "pairs": pairs,
            "games": done_games,
            "wins": wins,
            "losses": losses,
            "draws": draws,
            "winrate": wr,
            "elo": round(elo_from_winrate(wr), 1),
            "capped": capped,
            "fallbacks": st["fallbackCount"],
        }
    finally:
        w.close()


def finalize_trajectory(
    traj: List[Dict],
    terminal_outcome: float,
    gamma: float = 0.995,
    lam: float = 0.95,
) -> List[Dict]:
    if not traj:
        return []
    rewards = [float(step["reward"]) for step in traj]
    rewards[-1] += terminal_outcome
    values = [float(step["value"]) for step in traj]
    n = len(traj)
    advs = [0.0] * n
    gae = 0.0
    for t in reversed(range(n)):
        next_val = 0.0 if t == n - 1 else values[t + 1]
        delta = rewards[t] + gamma * next_val - values[t]
        gae = delta + gamma * lam * gae
        advs[t] = gae
    out: List[Dict] = []
    for t, step in enumerate(traj):
        out.append({
            "obs": step["obs"],
            "cands": step["cands"],
            "action": step["action"],
            "logprob": step["logprob"],
            "advantage": advs[t],
            "return": advs[t] + values[t],
            "valid_pi": bool(step.get("valid_pi", True)),
        })
    return out


def prune_snapshots(snapshot_paths: List[str], max_keep: int = 24) -> List[str]:
    if len(snapshot_paths) <= max_keep:
        return snapshot_paths
    # Always keep the earliest anchor and newest snapshot, evenly spacing the rest.
    keep_indices = {0, len(snapshot_paths) - 1}
    step = (len(snapshot_paths) - 1) / float(max_keep - 1)
    for k in range(1, max_keep - 1):
        keep_indices.add(int(round(k * step)))
    kept = [snapshot_paths[i] for i in sorted(keep_indices)]
    return kept


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--features", required=True)
    ap.add_argument("--decks", required=True)
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--init", default="")
    ap.add_argument("--resume", default="")
    ap.add_argument("--total-games", type=int, default=600)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--slots", type=int, default=12)
    ap.add_argument("--planner-slots", type=int, default=0, help="Number of slots per worker playing vs_planner")
    ap.add_argument("--base-port", type=int, default=19200)
    ap.add_argument("--batch-games", type=int, default=64)
    ap.add_argument("--minibatch", type=int, default=256)
    ap.add_argument("--ppo-epochs", type=int, default=3)
    ap.add_argument("--lr", type=float, default=3e-4)
    ap.add_argument("--min-lr", type=float, default=3e-5)
    ap.add_argument("--target-kl", type=float, default=0.03)
    ap.add_argument("--clip", type=float, default=0.2)
    ap.add_argument("--ent-coef", type=float, default=0.015)
    ap.add_argument("--eval-every", type=int, default=300)
    ap.add_argument("--eval-games", type=int, default=20)
    ap.add_argument("--auto-export-bc", default="", help="Optional .jsonl sample file to auto-export best_policy_int8.json")
    ap.add_argument("--seed", type=int, default=2026)
    args = ap.parse_args()

    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
    os.makedirs(args.out_dir, exist_ok=True)
    snap_dir = os.path.join(args.out_dir, "snapshots")
    os.makedirs(snap_dir, exist_ok=True)
    metrics_path = os.path.join(args.out_dir, "metrics.jsonl")

    def log_metric(obj: Dict) -> None:
        with open(metrics_path, "a", encoding="utf-8") as mf:
            mf.write(json.dumps(obj) + "\n")

    random.seed(args.seed)
    np.random.seed(args.seed)
    torch.manual_seed(args.seed)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"PPO training on device={device} ({torch.cuda.get_device_name(0) if device.type == 'cuda' else 'CPU'})")

    with open(args.features, "r", encoding="utf-8") as f:
        feat_meta = json.load(f)
    with open(args.decks, "r", encoding="utf-8") as f:
        num_decks = len(json.load(f)["decks"])

    cfg = PolicyConfig(
        vocab_size=int(feat_meta["vocabSize"]),
        card_raw_dim=int(feat_meta["cardRawDim"]),
    )
    card_raw = np.asarray(feat_meta["features"], dtype=np.float32)
    model = CardWarsPolicy(cfg, card_raw).to(device)
    opp_model = CardWarsPolicy(cfg, card_raw).to(device)
    opp_model.eval()
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, eps=1e-5)

    games_played = 0
    best_score = -1.0
    snapshot_paths: List[str] = []
    if args.resume and os.path.exists(args.resume):
        ckpt = torch.load(args.resume, map_location=device, weights_only=False)
        model.load_state_dict(ckpt["model_state"])
        if "opt_state" in ckpt:
            opt.load_state_dict(ckpt["opt_state"])
        games_played = int(ckpt.get("games_played", 0))
        best_score = float(ckpt.get("best_score", -1.0))
        print(f"Resumed from {args.resume} at games={games_played}, best={best_score:.3f}")
    elif args.init and os.path.exists(args.init):
        ckpt = torch.load(args.init, map_location=device, weights_only=False)
        model.load_state_dict(ckpt["model_state"])
        print(f"Initialized weights from checkpoint {args.init}")
        snapshot_paths.append(args.init)

    if os.path.isdir(snap_dir):
        for fn in sorted(os.listdir(snap_dir)):
            if fn.endswith(".pt"):
                p = os.path.join(snap_dir, fn)
                if p not in snapshot_paths:
                    snapshot_paths.append(p)
    snapshot_paths = prune_snapshots(snapshot_paths, 24)

    opp_model_loaded = False
    if snapshot_paths:
        snap_ckpt = torch.load(random.choice(snapshot_paths), map_location=device, weights_only=False)
        opp_model.load_state_dict(snap_ckpt["model_state"])
        opp_model_loaded = True

    ensure_worker_bundle(repo_root, args.decks)

    workers: List[NodeWorker] = []
    try:
        for wi in range(args.workers):
            workers.append(
                NodeWorker(
                    repo_root,
                    args.base_port + wi,
                    args.slots,
                    args.seed + wi * 10007,
                    args.decks,
                    deck_mode="mixed",
                    skip_build=True,
                )
            )

        # Configure opponent mix across slots:
        # slot 0 = vs_heuristic anchor, slots 1..planner_slots = vs_planner (optional),
        # next 2 slots = past-snapshot selfplay, remaining = latest selfplay.
        past_opp_slots = set()
        pending_by_w: List[List[Dict]] = []
        active_trajs: List[Dict[Tuple[int, str], List[Dict]]] = [{} for _ in range(args.workers)]
        for wi, w in enumerate(workers):
            slot_modes: List[str] = []
            for s in range(args.slots):
                if s == 0:
                    slot_modes.append("vs_heuristic")
                elif s <= args.planner_slots:
                    slot_modes.append("vs_planner")
                else:
                    slot_modes.append("selfplay")
                    if len(past_opp_slots) < 2:
                        past_opp_slots.add(s)
            sides = ["p1" if s % 2 == 0 else "p2" for s in range(args.slots)]
            resp = w.call({"op": "reset", "slotModes": slot_modes, "controlledSides": sides})
            if resp["vocabHash"] != feat_meta["vocabHash"]:
                raise RuntimeError("Worker vocabHash mismatch with card_features.json!")
            pending_by_w.append(resp["observations"])

        t_start = time.time()
        next_eval = games_played + args.eval_every
        total_capped = 0
        total_fallbacks_prev = 0
        update_idx = 0

        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            while games_played < args.total_games:
                samples: List[Dict] = []
                batch_games = 0
                batch_t0 = time.time()

                # Rotate past-snapshot opponent each update.
                if snapshot_paths:
                    snap_ckpt = torch.load(random.choice(snapshot_paths), map_location=device, weights_only=False)
                    opp_model.load_state_dict(snap_ckpt["model_state"])
                    opp_model_loaded = True

                while batch_games < args.batch_games and (games_played + batch_games) < args.total_games:
                    main_obs: List[Dict] = []
                    main_refs: List[Tuple[int, Dict]] = []
                    opp_obs: List[Dict] = []
                    opp_refs: List[Tuple[int, Dict]] = []

                    for wi in range(args.workers):
                        for ob in pending_by_w[wi]:
                            is_past_opp = (
                                opp_model_loaded
                                and ob["slotId"] in past_opp_slots
                                and ob["actor"] == "p2"
                            )
                            if is_past_opp:
                                opp_obs.append(ob)
                                opp_refs.append((wi, ob))
                            else:
                                main_obs.append(ob)
                                main_refs.append((wi, ob))

                    main_acts, main_lps, main_vals = infer_actions(model, main_obs, device, greedy=False)
                    opp_acts, _, _ = infer_actions(opp_model, opp_obs, device, greedy=False) if opp_obs else ([], [], [])

                    step_payloads: List[List[Dict]] = [[] for _ in range(args.workers)]
                    slot_last_key: List[Dict[int, Tuple[int, str]]] = [{} for _ in range(args.workers)]
                    for (wi, ob), a, lp, v in zip(main_refs, main_acts, main_lps, main_vals):
                        key = (ob["slotId"], ob["actor"])
                        buf = active_trajs[wi].setdefault(key, [])
                        if buf:
                            buf[-1]["reward"] += float(ob["reward"])
                        buf.append({
                            "obs": ob["obs"],
                            "cands": ob["cands"],
                            "action": a,
                            "logprob": lp,
                            "value": v,
                            "reward": 0.0,
                            "valid_pi": True,
                        })
                        slot_last_key[wi][ob["slotId"]] = key
                        step_payloads[wi].append({"slotId": ob["slotId"], "actionIdx": a})

                    for (wi, ob), a in zip(opp_refs, opp_acts):
                        step_payloads[wi].append({"slotId": ob["slotId"], "actionIdx": a})

                    futures = [
                        pool.submit(workers[wi].call, {"op": "step", "actions": step_payloads[wi]})
                        for wi in range(args.workers)
                    ]
                    for wi, fut in enumerate(futures):
                        resp = fut.result()
                        # Mask out fallback actions so illegal choices never corrupt PPO policy gradients.
                        for sr in resp.get("stepResults", []):
                            if sr.get("fallback"):
                                lk = slot_last_key[wi].get(sr["slotId"])
                                if lk is not None and active_trajs[wi].get(lk):
                                    active_trajs[wi][lk][-1]["valid_pi"] = False
                        for cg in resp["completed"]:
                            batch_games += 1
                            if cg["capped"]:
                                total_capped += 1
                            sid = cg["slotId"]
                            for actor_name, out_val in [("p1", cg["p1Outcome"]), ("p2", cg["p2Outcome"])]:
                                key = (sid, actor_name)
                                traj = active_trajs[wi].pop(key, [])
                                if traj:
                                    samples.extend(finalize_trajectory(traj, float(out_val)))
                        pending_by_w[wi] = resp["observations"]

                if not samples:
                    break

                # Normalize advantages over policy-valid steps.
                valid_advs = [float(s["advantage"]) for s in samples if s["valid_pi"]]
                if valid_advs:
                    adv_arr = np.asarray(valid_advs, dtype=np.float32)
                    adv_mean = float(adv_arr.mean())
                    adv_std = float(adv_arr.std()) + 1e-8
                else:
                    adv_mean = 0.0
                    adv_std = 1.0
                for s in samples:
                    s["norm_adv"] = (float(s["advantage"]) - adv_mean) / adv_std

                progress = min(1.0, (games_played + batch_games) / max(1, args.total_games))
                cur_ent_coef = args.ent_coef * (1.0 - 0.65 * progress)
                cur_lr = args.min_lr + 0.5 * (args.lr - args.min_lr) * (1.0 + math.cos(math.pi * progress))
                for pg in opt.param_groups:
                    pg["lr"] = cur_lr

                model.train()
                pi_losses_log: List[float] = []
                vf_losses_log: List[float] = []
                ent_log: List[float] = []
                kl_log: List[float] = []
                kl_stopped = False

                for _ep in range(args.ppo_epochs):
                    random.shuffle(samples)
                    ep_kls: List[float] = []
                    for start in range(0, len(samples), args.minibatch):
                        chunk = samples[start : start + args.minibatch]
                        if len(chunk) < 8:
                            continue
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
                        padded, valid_mask = scatter_logits(
                            flat_logits,
                            batch["cand_batch_idx"],
                            batch["cand_local_idx"],
                            batch["batch_size"],
                            batch["max_k"],
                        )
                        log_probs = F.log_softmax(padded, dim=1)
                        probs = log_probs.exp()
                        safe_lp = log_probs.masked_fill(~valid_mask, 0.0)
                        ent_per = -(probs * safe_lp).sum(dim=1)
                        action_t = torch.tensor([int(it["action"]) for it in chunk], dtype=torch.long, device=device)
                        arange_b = torch.arange(batch["batch_size"], device=device)
                        new_lp_t = log_probs[arange_b, action_t]
                        old_lp_t = torch.tensor([float(it["logprob"]) for it in chunk], dtype=torch.float32, device=device)
                        adv_t = torch.tensor([float(it["norm_adv"]) for it in chunk], dtype=torch.float32, device=device)
                        ret_t = torch.tensor([float(it["return"]) for it in chunk], dtype=torch.float32, device=device)
                        pi_mask = torch.tensor([1.0 if it["valid_pi"] else 0.0 for it in chunk], dtype=torch.float32, device=device)
                        pi_denom = pi_mask.sum().clamp(min=1.0)

                        ratio = (new_lp_t - old_lp_t).exp()
                        surr1 = ratio * adv_t
                        surr2 = ratio.clamp(1.0 - args.clip, 1.0 + args.clip) * adv_t
                        pi_loss = -(torch.min(surr1, surr2) * pi_mask).sum() / pi_denom
                        ent_t = (ent_per * pi_mask).sum() / pi_denom
                        vf_loss = F.mse_loss(val, ret_t)
                        loss = pi_loss + 0.5 * vf_loss - cur_ent_coef * ent_t

                        approx_kl = float(((old_lp_t - new_lp_t) * pi_mask).sum().item() / max(1.0, float(pi_mask.sum().item())))
                        ep_kls.append(approx_kl)

                        opt.zero_grad(set_to_none=True)
                        loss.backward()
                        torch.nn.utils.clip_grad_norm_(model.parameters(), 0.5)
                        opt.step()

                        pi_losses_log.append(float(pi_loss.item()))
                        vf_losses_log.append(float(vf_loss.item()))
                        ent_log.append(float(ent_t.item()))
                        kl_log.append(approx_kl)

                    if args.target_kl > 0 and ep_kls and float(np.mean(ep_kls)) > args.target_kl:
                        kl_stopped = True
                        break

                games_played += batch_games
                update_idx += 1
                total_fallbacks = sum(w.call({"op": "stats"})["fallbackCount"] for w in workers)
                fb_delta = total_fallbacks - total_fallbacks_prev
                total_fallbacks_prev = total_fallbacks
                masked_cnt = sum(1 for s in samples if not s["valid_pi"])
                batch_sec = time.time() - batch_t0
                total_min = (time.time() - t_start) / 60.0
                gpm = batch_games / max(1e-6, batch_sec / 60.0)
                print(
                    f"[upd {update_idx}] games={games_played}/{args.total_games} (+{batch_games}, {gpm:.1f} g/min) | "
                    f"n={len(samples)}(mask={masked_cnt}) | pi={np.mean(pi_losses_log):.4f} vf={np.mean(vf_losses_log):.4f} "
                    f"ent={np.mean(ent_log):.3f} kl={np.mean(kl_log):.4f}{'*' if kl_stopped else ''} lr={cur_lr:.2e} | "
                    f"cap={total_capped} fb={fb_delta} | {total_min:.2f}m"
                )
                log_metric({
                    "kind": "update",
                    "upd": update_idx,
                    "games": games_played,
                    "gpm": round(gpm, 1),
                    "samples": len(samples),
                    "masked": masked_cnt,
                    "pi": round(float(np.mean(pi_losses_log)), 5),
                    "vf": round(float(np.mean(vf_losses_log)), 5),
                    "ent": round(float(np.mean(ent_log)), 4),
                    "kl": round(float(np.mean(kl_log)), 5),
                    "kl_stop": kl_stopped,
                    "lr": cur_lr,
                    "capped": total_capped,
                    "fb_delta": fb_delta,
                })

                latest_path = os.path.join(args.out_dir, "latest.pt")
                torch.save(
                    {
                        "cfg": cfg.__dict__,
                        "vocabHash": feat_meta["vocabHash"],
                        "model_state": model.state_dict(),
                        "opt_state": opt.state_dict(),
                        "games_played": games_played,
                        "best_score": best_score,
                    },
                    latest_path,
                )

                if games_played >= next_eval or games_played >= args.total_games:
                    next_eval = games_played + args.eval_every
                    ev_h = eval_against(
                        repo_root, model, device, args.decks, num_decks, "vs_heuristic", args.eval_games, args.base_port + 50, args.seed + 555
                    )
                    ev_p = eval_against(
                        repo_root, model, device, args.decks, num_decks, "vs_planner", args.eval_games, args.base_port + 51, args.seed + 777
                    )
                    print(
                        f"  EVAL @ {games_played}: vs_heuristic={ev_h['wins']}W-{ev_h['losses']}L-{ev_h['draws']}D "
                        f"({ev_h['winrate']*100:.1f}%, Elo={ev_h['elo']:+.0f}, cap={ev_h['capped']}, fb={ev_h['fallbacks']}) | "
                        f"vs_planner={ev_p['wins']}W-{ev_p['losses']}L-{ev_p['draws']}D "
                        f"({ev_p['winrate']*100:.1f}%, Elo={ev_p['elo']:+.0f}, cap={ev_p['capped']}, fb={ev_p['fallbacks']})"
                    )
                    log_metric({"kind": "eval", "games": games_played, "vs_heuristic": ev_h, "vs_planner": ev_p})
                    combo = 0.4 * ev_h["winrate"] + 0.6 * ev_p["winrate"]
                    if combo >= best_score:
                        best_score = combo
                        best_path = os.path.join(args.out_dir, "best.pt")
                        torch.save(
                            {
                                "cfg": cfg.__dict__,
                                "vocabHash": feat_meta["vocabHash"],
                                "model_state": model.state_dict(),
                                "games_played": games_played,
                                "best_score": best_score,
                                "eval_heuristic": ev_h,
                                "eval_planner": ev_p,
                            },
                            best_path,
                        )
                        if args.auto_export_bc and os.path.exists(args.auto_export_bc):
                            exp_script = os.path.join(os.path.dirname(__file__), "export_model.py")
                            subprocess.run(
                                [
                                    sys.executable,
                                    exp_script,
                                    "--features",
                                    args.features,
                                    "--ckpt",
                                    best_path,
                                    "--out-model",
                                    os.path.join(args.out_dir, "best_policy_int8.json"),
                                    "--bc-data",
                                    args.auto_export_bc,
                                    "--out-parity",
                                    os.path.join(args.out_dir, "best_parity_samples.json"),
                                ],
                                check=False,
                            )
                    snap_path = os.path.join(snap_dir, f"games_{games_played}.pt")
                    torch.save({"cfg": cfg.__dict__, "model_state": model.state_dict()}, snap_path)
                    snapshot_paths.append(snap_path)
                    snapshot_paths = prune_snapshots(snapshot_paths, 24)
    finally:
        for w in workers:
            w.close()


if __name__ == "__main__":
    main()
