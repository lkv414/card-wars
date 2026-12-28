from __future__ import annotations

import argparse
import os
import subprocess
import sys
import time
from typing import Dict

PRESETS: Dict[str, Dict] = {
    "quick": {
        "s1_bc_games": 80,
        "s1_shard_games": 40,
        "s1_bc_epochs": 2,
        "s2_ppo_games": 128,
        "s2_batch_games": 64,
        "s2_eval_every": 128,
        "s2_eval_games": 12,
        "s3a_iter_games": 40,
        "s3a_shard_games": 40,
        "s3a_distill_epochs": 2,
        "s3a_ppo_games": 64,
        "s3a_eval_every": 64,
        "s3a_eval_games": 12,
        "s3b_iter_games": 0,
        "s3b_shard_games": 40,
        "s3b_distill_epochs": 2,
        "s3b_ppo_games": 0,
        "s3b_eval_every": 64,
        "s3b_eval_games": 12,
        "arena_pairs": 4,
        "calibrate": False,
    },
    "medium": {
        "s1_bc_games": 4000,
        "s1_shard_games": 250,
        "s1_bc_epochs": 8,
        "s2_ppo_games": 60000,
        "s2_batch_games": 128,
        "s2_eval_every": 5000,
        "s2_eval_games": 40,
        "s3a_iter_games": 2000,
        "s3a_shard_games": 200,
        "s3a_distill_epochs": 4,
        "s3a_ppo_games": 15000,
        "s3a_eval_every": 3000,
        "s3a_eval_games": 40,
        "s3b_iter_games": 0,
        "s3b_shard_games": 200,
        "s3b_distill_epochs": 4,
        "s3b_ppo_games": 0,
        "s3b_eval_every": 3000,
        "s3b_eval_games": 40,
        "arena_pairs": 30,
        "calibrate": True,
    },
    "overnight": {
        "s1_bc_games": 8000,
        "s1_shard_games": 250,
        "s1_bc_epochs": 9,
        "s2_ppo_games": 140000,
        "s2_batch_games": 128,
        "s2_eval_every": 10000,
        "s2_eval_games": 60,
        "s3a_iter_games": 3000,
        "s3a_shard_games": 250,
        "s3a_distill_epochs": 5,
        "s3a_ppo_games": 25000,
        "s3a_eval_every": 5000,
        "s3a_eval_games": 60,
        "s3b_iter_games": 0,
        "s3b_shard_games": 250,
        "s3b_distill_epochs": 4,
        "s3b_ppo_games": 0,
        "s3b_eval_every": 5000,
        "s3b_eval_games": 60,
        "arena_pairs": 40,
        "calibrate": True,
    },
    "master": {
        "s1_bc_games": 6000,
        "s1_shard_games": 250,
        "s1_bc_epochs": 8,
        "s2_ppo_games": 140000,
        "s2_batch_games": 128,
        "s2_eval_every": 10000,
        "s2_eval_games": 60,
        "s3a_iter_games": 2500,
        "s3a_shard_games": 250,
        "s3a_distill_epochs": 5,
        "s3a_ppo_games": 25000,
        "s3a_eval_every": 5000,
        "s3a_eval_games": 60,
        "s3b_iter_games": 2500,
        "s3b_shard_games": 250,
        "s3b_distill_epochs": 4,
        "s3b_ppo_games": 25000,
        "s3b_eval_every": 5000,
        "s3b_eval_games": 60,
        "arena_pairs": 40,
        "calibrate": True,
    },
}


def run_cmd(cmd: list[str], cwd: str) -> None:
    print(f"\n>>> {' '.join(cmd)}", flush=True)
    res = subprocess.run(cmd, cwd=cwd)
    if res.returncode != 0:
        raise RuntimeError(f"Command failed ({res.returncode}): {' '.join(cmd)}")


def first_shard_file(shard_dir: str) -> str:
    for fn in sorted(os.listdir(shard_dir)):
        if fn.endswith(".jsonl") and not fn.endswith(".tmp"):
            return os.path.join(shard_dir, fn)
    raise RuntimeError(f"No .jsonl shard found in {shard_dir}")


def ckpt_games_reached(ckpt_path: str) -> int:
    if not os.path.exists(ckpt_path):
        return 0
    try:
        import torch
        ckpt = torch.load(ckpt_path, map_location="cpu", weights_only=False)
        return int(ckpt.get("games_played", 0))
    except Exception:
        return 0


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--preset", default="master", choices=list(PRESETS.keys()))
    ap.add_argument("--stage", default="all", choices=["0", "1", "2", "3", "all"])
    ap.add_argument("--run-name", default="master_v1")
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--slots", type=int, default=12)
    ap.add_argument("--batch-games", type=int, default=0)
    ap.add_argument("--minibatch", type=int, default=256)
    ap.add_argument("--base-dir", default="")
    ap.add_argument("--resume", action="store_true")
    args = ap.parse_args()

    cfg = PRESETS[args.preset]
    batch_games = args.batch_games if args.batch_games > 0 else int(cfg["s2_batch_games"])
    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
    rl_dir = os.path.dirname(os.path.abspath(__file__))
    default_base = (
        r"C:\Users\dankk\.gemini\antigravity\brain\6134c6c1-e95c-431b-89e1-5bf3f40cbeab\scratch\rl-runs"
    )
    base_dir = args.base_dir or os.environ.get("RL_SCRATCH_DIR") or default_base
    meta_path = os.path.join(base_dir, "evolved_meta_798.json")
    features_path = os.path.join(base_dir, "card_features.json")
    decks_path = os.path.join(base_dir, "training_decks.json")
    run_dir = os.path.join(base_dir, args.run_name)
    os.makedirs(run_dir, exist_ok=True)

    s1_shards = os.path.join(run_dir, "s1_bc_shards")
    s1_ckpt = os.path.join(run_dir, "s1_bc_init.pt")
    s2_dir = os.path.join(run_dir, "s2_ppo")
    s2_latest = os.path.join(s2_dir, "latest.pt")
    s2_best = os.path.join(s2_dir, "best.pt")
    s2_model = os.path.join(run_dir, "s2_policy_int8.json")
    s2_parity = os.path.join(run_dir, "s2_parity.json")

    s3a_shards = os.path.join(run_dir, "s3a_hybrid_shards")
    s3a_distill = os.path.join(run_dir, "s3a_distilled.pt")
    s3a_ppo_dir = os.path.join(run_dir, "s3a_ppo_polish")
    s3a_latest = os.path.join(s3a_ppo_dir, "latest.pt")
    s3a_best = os.path.join(s3a_ppo_dir, "best.pt")
    s3a_model = os.path.join(run_dir, "s3a_policy_int8.json")
    s3a_parity = os.path.join(run_dir, "s3a_parity.json")

    s3b_shards = os.path.join(run_dir, "s3b_hybrid_shards")
    s3b_distill = os.path.join(run_dir, "s3b_distilled.pt")
    s3b_ppo_dir = os.path.join(run_dir, "s3b_ppo_polish")
    s3b_latest = os.path.join(s3b_ppo_dir, "latest.pt")
    s3b_best = os.path.join(s3b_ppo_dir, "best.pt")

    final_model = os.path.join(run_dir, "final_policy_int8.json")
    final_parity = os.path.join(run_dir, "final_parity.json")

    t_start = time.time()
    print(f"=== Card Wars Master RL Pipeline: preset={args.preset}, stage={args.stage}, run={run_dir} ===", flush=True)

    # STAGE 0: Evolve 28 798-card meta decks + export features & legal pool.
    if args.stage in ("0", "all"):
        if not (args.resume and os.path.exists(meta_path)):
            run_cmd([
                "node",
                os.path.join(rl_dir, "run-rl-tool.mjs"),
                "evolve-meta-decks.ts",
                "--out", meta_path,
            ], repo_root)
        if not (args.resume and os.path.exists(features_path) and os.path.exists(decks_path)):
            run_cmd([
                "node",
                os.path.join(rl_dir, "run-rl-tool.mjs"),
                "export-card-features.ts",
                "--out-dir", base_dir,
            ], repo_root)

    # STAGE 1: Parallel BC Warm-Start from Stage-1 1.5-ply planner.
    if args.stage in ("1", "all"):
        if args.resume and os.path.exists(s1_ckpt):
            print(f"[RESUME] Skipping completed Stage 1 BC checkpoint: {s1_ckpt}", flush=True)
        else:
            collect_cmd = [
                sys.executable,
                os.path.join(rl_dir, "collect_bc_parallel.py"),
                "--decks", decks_path,
                "--out-dir", s1_shards,
                "--games", str(cfg["s1_bc_games"]),
                "--shard-games", str(cfg["s1_shard_games"]),
                "--workers", str(args.workers),
                "--teacher", "planner",
                "--seed", "2026",
            ]
            if args.resume:
                collect_cmd.append("--resume")
            run_cmd(collect_cmd, repo_root)

            run_cmd([
                sys.executable,
                os.path.join(rl_dir, "train_bc.py"),
                "--features", features_path,
                "--data", s1_shards,
                "--out", s1_ckpt,
                "--epochs", str(cfg["s1_bc_epochs"]),
                "--batch-size", "128",
                "--lr", "1e-3",
            ], repo_root)

    # STAGE 2: Massive Self-Play PPO + Snapshot Pool + Anchor.
    if args.stage in ("2", "all"):
        sample_shard = first_shard_file(s1_shards) if os.path.isdir(s1_shards) else ""
        if args.resume and ckpt_games_reached(s2_latest) >= int(cfg["s2_ppo_games"]):
            print(f"[RESUME] Stage 2 PPO already reached {cfg['s2_ppo_games']} games.", flush=True)
        else:
            ppo_cmd = [
                sys.executable,
                os.path.join(rl_dir, "train_ppo.py"),
                "--features", features_path,
                "--decks", decks_path,
                "--out-dir", s2_dir,
                "--total-games", str(cfg["s2_ppo_games"]),
                "--workers", str(args.workers),
                "--slots", str(args.slots),
                "--batch-games", str(batch_games),
                "--minibatch", str(args.minibatch),
                "--eval-every", str(cfg["s2_eval_every"]),
                "--eval-games", str(cfg["s2_eval_games"]),
                "--lr", "3e-4",
                "--min-lr", "3e-5",
                "--target-kl", "0.03",
                "--base-port", "19300",
            ]
            if args.resume and os.path.exists(s2_latest):
                ppo_cmd.extend(["--resume", s2_latest])
            elif os.path.exists(s1_ckpt):
                ppo_cmd.extend(["--init", s1_ckpt])
            if sample_shard:
                ppo_cmd.extend(["--auto-export-bc", sample_shard])
            run_cmd(ppo_cmd, repo_root)

        chosen_s2 = s2_best if os.path.exists(s2_best) else s2_latest
        if sample_shard and not (args.resume and os.path.exists(s2_model)):
            run_cmd([
                sys.executable,
                os.path.join(rl_dir, "export_model.py"),
                "--features", features_path,
                "--ckpt", chosen_s2,
                "--out-model", s2_model,
                "--bc-data", sample_shard,
                "--out-parity", s2_parity,
            ], repo_root)

    # STAGE 3A (+ optional STAGE 3B): 2-Cycle AlphaZero-lite Expert Iteration + Final Arena & Calibration.
    if args.stage in ("3", "all"):
        src_s2 = s2_best if os.path.exists(s2_best) else s2_latest
        if not os.path.exists(src_s2):
            raise RuntimeError(f"Stage 3 requires Stage 2 checkpoint at {src_s2}")
        sample_shard = first_shard_file(s1_shards) if os.path.isdir(s1_shards) else ""
        if not os.path.exists(s2_model):
            run_cmd([
                sys.executable,
                os.path.join(rl_dir, "export_model.py"),
                "--features", features_path,
                "--ckpt", src_s2,
                "--out-model", s2_model,
                "--bc-data", sample_shard,
                "--out-parity", s2_parity,
            ], repo_root)

        # --- Cycle 3A ---
        if args.resume and os.path.exists(s3a_distill):
            print(f"[RESUME] Skipping completed Stage 3A distill: {s3a_distill}", flush=True)
        else:
            iter_cmd = [
                sys.executable,
                os.path.join(rl_dir, "collect_bc_parallel.py"),
                "--decks", decks_path,
                "--out-dir", s3a_shards,
                "--games", str(cfg["s3a_iter_games"]),
                "--shard-games", str(cfg["s3a_shard_games"]),
                "--workers", str(args.workers),
                "--teacher", "hybrid",
                "--policy", s2_model,
                "--seed", "9090",
            ]
            if args.resume:
                iter_cmd.append("--resume")
            run_cmd(iter_cmd, repo_root)

            run_cmd([
                sys.executable,
                os.path.join(rl_dir, "train_bc.py"),
                "--features", features_path,
                "--data", s3a_shards,
                "--resume", src_s2,
                "--out", s3a_distill,
                "--epochs", str(cfg["s3a_distill_epochs"]),
                "--batch-size", "128",
                "--lr", "3e-4",
            ], repo_root)

        if args.resume and ckpt_games_reached(s3a_latest) >= int(cfg["s3a_ppo_games"]):
            print(f"[RESUME] Stage 3A PPO polish already reached {cfg['s3a_ppo_games']} games.", flush=True)
        else:
            polish_a_cmd = [
                sys.executable,
                os.path.join(rl_dir, "train_ppo.py"),
                "--features", features_path,
                "--decks", decks_path,
                "--out-dir", s3a_ppo_dir,
                "--total-games", str(cfg["s3a_ppo_games"]),
                "--workers", str(args.workers),
                "--slots", str(args.slots),
                "--planner-slots", "1",
                "--batch-games", str(batch_games),
                "--minibatch", str(args.minibatch),
                "--eval-every", str(cfg["s3a_eval_every"]),
                "--eval-games", str(cfg["s3a_eval_games"]),
                "--lr", "1.5e-4",
                "--min-lr", "2e-5",
                "--target-kl", "0.025",
                "--base-port", "19400",
            ]
            if args.resume and os.path.exists(s3a_latest):
                polish_a_cmd.extend(["--resume", s3a_latest])
            else:
                polish_a_cmd.extend(["--init", s3a_distill])
            if sample_shard:
                polish_a_cmd.extend(["--auto-export-bc", sample_shard])
            run_cmd(polish_a_cmd, repo_root)

        chosen_s3a = s3a_best if os.path.exists(s3a_best) else s3a_latest
        sample_for_s3a = first_shard_file(s3a_shards)
        run_cmd([
            sys.executable,
            os.path.join(rl_dir, "export_model.py"),
            "--features", features_path,
            "--ckpt", chosen_s3a,
            "--out-model", s3a_model,
            "--bc-data", sample_for_s3a,
            "--out-parity", s3a_parity,
        ], repo_root)

        chosen_final = chosen_s3a
        sample_for_final = sample_for_s3a

        # --- Cycle 3B (Master 2nd Expert Iteration) ---
        if int(cfg["s3b_iter_games"]) > 0 and int(cfg["s3b_ppo_games"]) > 0:
            if args.resume and os.path.exists(s3b_distill):
                print(f"[RESUME] Skipping completed Stage 3B distill: {s3b_distill}", flush=True)
            else:
                iter_b_cmd = [
                    sys.executable,
                    os.path.join(rl_dir, "collect_bc_parallel.py"),
                    "--decks", decks_path,
                    "--out-dir", s3b_shards,
                    "--games", str(cfg["s3b_iter_games"]),
                    "--shard-games", str(cfg["s3b_shard_games"]),
                    "--workers", str(args.workers),
                    "--teacher", "hybrid",
                    "--policy", s3a_model,
                    "--seed", "19090",
                ]
                if args.resume:
                    iter_b_cmd.append("--resume")
                run_cmd(iter_b_cmd, repo_root)

                run_cmd([
                    sys.executable,
                    os.path.join(rl_dir, "train_bc.py"),
                    "--features", features_path,
                    "--data", s3b_shards,
                    "--resume", chosen_s3a,
                    "--out", s3b_distill,
                    "--epochs", str(cfg["s3b_distill_epochs"]),
                    "--batch-size", "128",
                    "--lr", "1.5e-4",
                ], repo_root)

            if args.resume and ckpt_games_reached(s3b_latest) >= int(cfg["s3b_ppo_games"]):
                print(f"[RESUME] Stage 3B PPO polish already reached {cfg['s3b_ppo_games']} games.", flush=True)
            else:
                polish_b_cmd = [
                    sys.executable,
                    os.path.join(rl_dir, "train_ppo.py"),
                    "--features", features_path,
                    "--decks", decks_path,
                    "--out-dir", s3b_ppo_dir,
                    "--total-games", str(cfg["s3b_ppo_games"]),
                    "--workers", str(args.workers),
                    "--slots", str(args.slots),
                    "--planner-slots", "2",
                    "--batch-games", str(batch_games),
                    "--minibatch", str(args.minibatch),
                    "--eval-every", str(cfg["s3b_eval_every"]),
                    "--eval-games", str(cfg["s3b_eval_games"]),
                    "--lr", "1e-4",
                    "--min-lr", "1e-5",
                    "--target-kl", "0.025",
                    "--base-port", "19450",
                ]
                if args.resume and os.path.exists(s3b_latest):
                    polish_b_cmd.extend(["--resume", s3b_latest])
                else:
                    polish_b_cmd.extend(["--init", s3b_distill])
                if sample_shard:
                    polish_b_cmd.extend(["--auto-export-bc", sample_shard])
                run_cmd(polish_b_cmd, repo_root)

            chosen_final = s3b_best if os.path.exists(s3b_best) else s3b_latest
            sample_for_final = first_shard_file(s3b_shards)

        # --- Final Export, Parity & Mirrored Hybrid Arena ---
        run_cmd([
            sys.executable,
            os.path.join(rl_dir, "export_model.py"),
            "--features", features_path,
            "--ckpt", chosen_final,
            "--out-model", final_model,
            "--bc-data", sample_for_final,
            "--out-parity", final_parity,
        ], repo_root)
        run_cmd([
            "node",
            os.path.join(rl_dir, "run-rl-tool.mjs"),
            "verify-parity.ts",
            "--model", final_model,
            "--parity", final_parity,
        ], repo_root)
        arena_cmd = [
            "node",
            os.path.join(rl_dir, "run-rl-tool.mjs"),
            "bench-hybrid.ts",
            "--model", final_model,
            "--decks", decks_path,
            "--pairs", str(cfg["arena_pairs"]),
        ]
        if cfg.get("calibrate"):
            arena_cmd.append("--calibrate")
        run_cmd(arena_cmd, repo_root)

    print(f"\n=== Pipeline finished cleanly in {(time.time()-t_start)/60.0:.2f} min ===", flush=True)


if __name__ == "__main__":
    main()
