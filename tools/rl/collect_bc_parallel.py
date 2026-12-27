from __future__ import annotations

import argparse
import os
import re
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Dict, List, Tuple


def prebundle_worker(repo_root: str, decks_path: str) -> None:
    """Bundle ts-worker.ts once with esbuild before spawning parallel shards."""
    import json
    import socket
    import struct

    env = dict(os.environ)
    env["RL_SKIP_BUILD"] = "0"
    port = 19098
    cmd = [
        "node",
        os.path.join(repo_root, "tools", "rl", "run-rl-tool.mjs"),
        "ts-worker.ts",
        "--decks",
        decks_path,
        "--port",
        str(port),
        "--slots",
        "1",
    ]
    proc = subprocess.Popen(cmd, cwd=repo_root, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    deadline = time.time() + 25.0
    while time.time() < deadline:
        if proc.poll() is not None:
            break
        try:
            s = socket.create_connection(("127.0.0.1", port), timeout=1.0)
            msg = json.dumps({"op": "shutdown"}).encode("utf-8")
            s.sendall(struct.pack("<I", len(msg)) + msg)
            s.close()
            break
        except OSError:
            time.sleep(0.15)
    try:
        proc.wait(timeout=5.0)
    except subprocess.TimeoutExpired:
        proc.kill()


def parse_summary(text: str) -> Dict[str, int]:
    out = {"games": 0, "decisions": 0, "capped": 0, "fallbacks": 0}
    for key in out:
        m = re.search(rf"{key}=(\d+)", text)
        if m:
            out[key] = int(m.group(1))
    return out


def run_shard(
    repo_root: str,
    shard_idx: int,
    games: int,
    seed: int,
    decks_path: str,
    deck_mode: str,
    teacher: str,
    policy_path: str,
    out_path: str,
) -> Tuple[int, Dict[str, int], float]:
    t0 = time.time()
    env = dict(os.environ)
    env["RL_SKIP_BUILD"] = "1"
    cmd = [
        "node",
        os.path.join(repo_root, "tools", "rl", "run-rl-tool.mjs"),
        "ts-worker.ts",
        "--collect-bc",
        "--decks",
        decks_path,
        "--deck-mode",
        deck_mode,
        "--games",
        str(games),
        "--seed",
        str(seed),
        "--teacher",
        teacher,
        "--out",
        out_path,
    ]
    if teacher == "hybrid":
        cmd.extend(["--policy", policy_path])
    tmp_path = out_path + ".tmp"
    cmd[cmd.index(out_path)] = tmp_path

    res = subprocess.run(cmd, cwd=repo_root, env=env, capture_output=True, text=True)
    if res.returncode != 0:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        raise RuntimeError(f"Shard {shard_idx} failed ({res.returncode}): {res.stderr}\n{res.stdout}")
    os.replace(tmp_path, out_path)
    stats = parse_summary(res.stdout)
    return shard_idx, stats, time.time() - t0


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--decks", required=True)
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--games", type=int, default=4000)
    ap.add_argument("--shard-games", type=int, default=250)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--deck-mode", default="mixed", choices=["mixed", "pool", "random"])
    ap.add_argument("--teacher", default="planner", choices=["planner", "hybrid"])
    ap.add_argument("--policy", default="")
    ap.add_argument("--seed", type=int, default=2026)
    ap.add_argument("--resume", action="store_true")
    args = ap.parse_args()

    if args.teacher == "hybrid" and (not args.policy or not os.path.exists(args.policy)):
        raise RuntimeError("--policy <int8.json> is required when --teacher hybrid")

    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
    os.makedirs(args.out_dir, exist_ok=True)
    prebundle_worker(repo_root, args.decks)

    tasks: List[Tuple[int, int, int, str]] = []
    remaining = args.games
    shard_idx = 0
    while remaining > 0:
        g = min(args.shard_games, remaining)
        remaining -= g
        out_path = os.path.join(args.out_dir, f"bc_shard_{shard_idx:04d}.jsonl")
        s_seed = args.seed + shard_idx * 100003
        if args.resume and os.path.exists(out_path) and os.path.getsize(out_path) > 0:
            print(f"Skipping existing shard {shard_idx:04d}: {out_path}")
        else:
            tasks.append((shard_idx, g, s_seed, out_path))
        shard_idx += 1

    if not tasks:
        print(f"All {shard_idx} shards already collected in {args.out_dir}")
        return

    print(
        f"Collecting {sum(t[1] for t in tasks)} BC games ({len(tasks)} shards, teacher={args.teacher}, workers={args.workers})..."
    )
    t_start = time.time()
    totals = {"games": 0, "decisions": 0, "capped": 0, "fallbacks": 0}
    done_shards = 0

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futs = [
            pool.submit(
                run_shard,
                repo_root,
                idx,
                g,
                s_seed,
                args.decks,
                args.deck_mode,
                args.teacher,
                args.policy,
                out_path,
            )
            for idx, g, s_seed, out_path in tasks
        ]
        for fut in as_completed(futs):
            idx, st, elapsed = fut.result()
            done_shards += 1
            for k in totals:
                totals[k] += st[k]
            wall_min = max(1e-6, (time.time() - t_start) / 60.0)
            print(
                f"  shard {idx:04d} done ({done_shards}/{len(tasks)}) in {elapsed:.1f}s | "
                f"+{st['games']}g +{st['decisions']}d cap={st['capped']} fb={st['fallbacks']} | "
                f"agg={totals['games']/wall_min:.1f} g/min"
            )

    wall_s = time.time() - t_start
    print(
        f"BC PARALLEL DONE: games={totals['games']}, decisions={totals['decisions']}, "
        f"capped={totals['capped']}, fallbacks={totals['fallbacks']}, "
        f"elapsed={wall_s:.1f}s ({totals['games']/max(1e-6, wall_s/60.0):.1f} g/min)"
    )


if __name__ == "__main__":
    main()
