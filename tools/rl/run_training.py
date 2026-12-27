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
        "s3_iter_games": 40,
        "s3_shard_games": 40,
        "s3_distill_epochs": 2,
        "s3_ppo_games": 64,
        "s3_eval_every": 64,
        "s3_eval_games": 12,
        "arena_pairs": 4,
    },
    "medium": {
        "s1_bc_games": 4000,
        "s1_shard_games": 250,
        "s1_bc_epochs": 8,
        "s2_ppo_games": 60000,
        "s2_batch_games": 128,
        "s2_eval_every": 5000,
        "s2_eval_games": 40,
        "s3_iter_games": 2000,
        "s3_shard_games": 200,
        "s3_distill_epochs": 4,
        "s3_ppo_games": 15000,
        "s3_eval_every": 3000,
        "s3_eval_games": 40,
        "arena_pairs": 40,
    },
    "overnight": {
        "s1_bc_games": 10000,
        "s1_shard_games": 250,
        "s1_bc_epochs": 10,
        "s2_ppo_games": 180000,
        "s2_batch_games": 128,
        "s2_eval_every": 10000,
        "s2_eval_games": 60,
        "s3_iter_games": 5000,
        "s3_shard_games": 250,
        "s3_distill_epochs": 5,
        "s3_ppo_games": 35000,
        "s3_eval_every": 5000,
        "s3_eval_games": 60,
        "arena_pairs": 60,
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


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--preset", default="medium", choices=list(PRESETS.keys()))
    ap.add_argument("--stage", default="all", choices=["1", "2", "3", "all"])
    ap.add_argument("--run-name", default="v1_run")
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--slots", type=int, default=12)
    ap.add_argument("--base-dir", default="")
    ap.add_argument("--resume", action="store_true")
    args = ap.parse_args()

    cfg = PRESETS[args.preset]
    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
    rl_dir = os.path.dirname(os.path.abspath(__file__))
    default_base = (
        r"C:\Users\dankk\.gemini\antigravity\brain\6134c6c1-e95c-431b-89e1-5bf3f40cbeab\scratch\rl-runs"
    )
    base_dir = args.base_dir or os.environ.get("RL_SCRATCH_DIR") or default_base
    features_path = os.path.join(base_dir, "card_features.json")
    decks_path = os.path.join(base_dir, "training_decks.json")
    run_dir = os.path.join(base_dir, args.run_name)
    os.makedirs(run_dir, exist_ok=True)

    s1_shards = os.path.join(run_dir, "s1_bc_shards")
    s1_ckpt = os.path.join(run_dir, "s1_bc_init.pt")
    s2_dir = os.path.join(run_dir, "s2_ppo")
    s2_best = os.path.join(s2_dir, "best.pt")
    s2_model = os.path.join(run_dir, "s2_policy_int8.json")
    s2_parity = os.path.join(run_dir, "s2_parity.json")
    s3_shards = os.path.join(run_dir, "s3_hybrid_shards")
    s3_distill = os.path.join(run_dir, "s3_distilled.pt")
    s3_ppo_dir = os.path.join(run_dir, "s3_ppo_polish")
    s3_best = os.path.join(s3_ppo_dir, "best.pt")
    final_model = os.path.join(run_dir, "final_policy_int8.json")
    final_parity = os.path.join(run_dir, "final_parity.json")

    t_start = time.time()
    print(f"=== Card Wars 3-Stage RL Pipeline: preset={args.preset}, stage={args.stage}, run={run_dir} ===")

    if not os.path.exists(features_path) or not os.path.exists(decks_path):
        run_cmd(["node", os.path.join(rl_dir, "run-rl-tool.mjs"), "export-card-features.ts", "--out-dir", base_dir], repo_root)

    # STAGE 1: Parallel Behavioral Cloning warm-start from Stage-1 1.5-ply planner.
    if args.stage in ("1", "all"):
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

    # STAGE 2: Large-scale Self-Play PPO + Snapshot Pool + Anchor.
    if args.stage in ("2", "all"):
        sample_shard = first_shard_file(s1_shards) if os.path.isdir(s1_shards) else ""
        ppo_cmd = [
            sys.executable,
            os.path.join(rl_dir, "train_ppo.py"),
            "--features", features_path,
            "--decks", decks_path,
            "--out-dir", s2_dir,
            "--total-games", str(cfg["s2_ppo_games"]),
            "--workers", str(args.workers),
            "--slots", str(args.slots),
            "--batch-games", str(cfg["s2_batch_games"]),
            "--eval-every", str(cfg["s2_eval_every"]),
            "--eval-games", str(cfg["s2_eval_games"]),
            "--lr", "3e-4",
            "--min-lr", "3e-5",
            "--target-kl", "0.03",
            "--base-port", "19300",
        ]
        s2_latest = os.path.join(s2_dir, "latest.pt")
        if args.resume and os.path.exists(s2_latest):
            ppo_cmd.extend(["--resume", s2_latest])
        elif os.path.exists(s1_ckpt):
            ppo_cmd.extend(["--init", s1_ckpt])
        if sample_shard:
            ppo_cmd.extend(["--auto-export-bc", sample_shard])
        run_cmd(ppo_cmd, repo_root)

        chosen_s2 = s2_best if os.path.exists(s2_best) else os.path.join(s2_dir, "latest.pt")
        if sample_shard:
            run_cmd([
                sys.executable,
                os.path.join(rl_dir, "export_model.py"),
                "--features", features_path,
                "--ckpt", chosen_s2,
                "--out-model", s2_model,
                "--bc-data", sample_shard,
                "--out-parity", s2_parity,
            ], repo_root)

    # STAGE 3: Expert Iteration (distill Hybrid NN+1.5-ply back into NN) + PPO polish vs Planner + Arena.
    if args.stage in ("3", "all"):
        src_ckpt = s2_best if os.path.exists(s2_best) else os.path.join(s2_dir, "latest.pt")
        if not os.path.exists(src_ckpt):
            raise RuntimeError(f"Stage 3 requires Stage 2 checkpoint at {src_ckpt}")
        sample_shard = first_shard_file(s1_shards) if os.path.isdir(s1_shards) else ""
        if not os.path.exists(s2_model):
            run_cmd([
                sys.executable,
                os.path.join(rl_dir, "export_model.py"),
                "--features", features_path,
                "--ckpt", src_ckpt,
                "--out-model", s2_model,
                "--bc-data", sample_shard,
                "--out-parity", s2_parity,
            ], repo_root)

        iter_cmd = [
            sys.executable,
            os.path.join(rl_dir, "collect_bc_parallel.py"),
            "--decks", decks_path,
            "--out-dir", s3_shards,
            "--games", str(cfg["s3_iter_games"]),
            "--shard-games", str(cfg["s3_shard_games"]),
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
            "--data", s3_shards,
            "--resume", src_ckpt,
            "--out", s3_distill,
            "--epochs", str(cfg["s3_distill_epochs"]),
            "--batch-size", "128",
            "--lr", "3e-4",
        ], repo_root)

        polish_cmd = [
            sys.executable,
            os.path.join(rl_dir, "train_ppo.py"),
            "--features", features_path,
            "--decks", decks_path,
            "--out-dir", s3_ppo_dir,
            "--init", s3_distill,
            "--total-games", str(cfg["s3_ppo_games"]),
            "--workers", str(args.workers),
            "--slots", str(args.slots),
            "--planner-slots", "1",
            "--batch-games", str(cfg["s2_batch_games"]),
            "--eval-every", str(cfg["s3_eval_every"]),
            "--eval-games", str(cfg["s3_eval_games"]),
            "--lr", "1.5e-4",
            "--min-lr", "1e-5",
            "--target-kl", "0.025",
            "--base-port", "19400",
        ]
        if sample_shard:
            polish_cmd.extend(["--auto-export-bc", sample_shard])
        run_cmd(polish_cmd, repo_root)

        chosen_final = s3_best if os.path.exists(s3_best) else os.path.join(s3_ppo_dir, "latest.pt")
        sample_for_parity = first_shard_file(s3_shards)
        run_cmd([
            sys.executable,
            os.path.join(rl_dir, "export_model.py"),
            "--features", features_path,
            "--ckpt", chosen_final,
            "--out-model", final_model,
            "--bc-data", sample_for_parity,
            "--out-parity", final_parity,
        ], repo_root)
        run_cmd([
            "node",
            os.path.join(rl_dir, "run-rl-tool.mjs"),
            "verify-parity.ts",
            "--model", final_model,
            "--parity", final_parity,
        ], repo_root)
        run_cmd([
            "node",
            os.path.join(rl_dir, "run-rl-tool.mjs"),
            "bench-hybrid.ts",
            "--model", final_model,
            "--decks", decks_path,
            "--pairs", str(cfg["arena_pairs"]),
        ], repo_root)

    print(f"\n=== Pipeline finished cleanly in {(time.time()-t_start)/60.0:.2f} min ===")


if __name__ == "__main__":
    main()
