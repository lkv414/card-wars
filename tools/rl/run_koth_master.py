"""Orchestrate Variant 2 Master KOTH across 6 parallel Node workers.

Phases:
  A. Fast parallel evolution (NN-Only 0-ply int8) for 7 physical land families + open wildcard.
  B. 7 Land Finals (FULL Master Hybrid NN+1.5-ply, w=70) + Open Wildcard Top-3 + Human Top-4 screen.
  C. 14-deck Global Grand Finals (mirrored Round-Robin, FULL Master Hybrid NN+1.5-ply, w=70).
  D. Verified report generator -> tools/master-koth-798.json with v3 share links.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RUNNER = ROOT / "tools" / "rl" / "run-rl-tool.mjs"
SCRIPT = "koth-master.ts"
LAND_TYPES = ["corn", "blue", "good", "ice", "sand", "swamp", "lava"]
FAMILIES = LAND_TYPES + ["open"]
DEFAULT_SCRATCH = Path(
    os.environ.get(
        "KOTH_SCRATCH_DIR",
        r"C:\Users\dankk\.gemini\antigravity\brain\6134c6c1-e95c-431b-89e1-5bf3f40cbeab\scratch\koth-master",
    )
)
DEFAULT_RL_SCRATCH = os.environ.get(
    "RL_SCRATCH_DIR",
    r"C:\Users\dankk\.gemini\antigravity\brain\6134c6c1-e95c-431b-89e1-5bf3f40cbeab\scratch\rl-runs",
)


def run_node(args: list[str], skip_build: bool = True, label: str = "") -> None:
    env = os.environ.copy()
    env["RL_SCRATCH_DIR"] = DEFAULT_RL_SCRATCH
    env["RL_SKIP_BUILD"] = "1" if skip_build else "0"
    cmd = ["node", str(RUNNER), SCRIPT, *args]
    t0 = time.time()
    proc = subprocess.run(cmd, cwd=str(ROOT), env=env, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"Command failed ({label or args}): exit {proc.returncode}")
    dt = time.time() - t0
    if label:
        print(f"[py] finished {label} in {dt:.1f}s", flush=True)


def merge_chunks(chunk_files: list[Path], out_file: Path, agent: str, pairs: int) -> list[dict]:
    merged: list[dict] = []
    for cf in chunk_files:
        data = json.loads(cf.read_text(encoding="utf-8"))
        merged.extend(data.get("matchups", []))
    out_file.write_text(
        json.dumps({"agent": agent, "pairs": pairs, "matchups": merged}, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    return merged


def standings_from_matchups(contenders: list[dict], matchups: list[dict]) -> list[tuple[dict, float, int]]:
    acc = {c["id"]: [0.0, 0, 0] for c in contenders}  # points, wins, games
    for m in matchups:
        a = acc.get(m["aId"])
        b = acc.get(m["bId"])
        if not a or not b:
            continue
        a[0] += m["aWins"] + 0.5 * m["draws"]
        a[1] += m["aWins"]
        a[2] += m["games"]
        b[0] += m["bWins"] + 0.5 * m["draws"]
        b[1] += m["bWins"]
        b[2] += m["games"]
    ranked = []
    for c in contenders:
        pts, wins, games = acc[c["id"]]
        wr = pts / games if games > 0 else 0.0
        ranked.append((c, wr, wins))
    ranked.sort(key=lambda x: (-x[1], -x[2], x[0]["id"]))
    return ranked


def run_parallel_round_robin(
    tag: str,
    contenders: list[dict],
    out_dir: Path,
    pairs: int,
    workers: int,
    seed: int,
    agent: str = "hybrid",
    resume: bool = False,
) -> tuple[Path, Path, list[dict]]:
    contenders_file = out_dir / f"{tag}_contenders.json"
    results_file = out_dir / f"{tag}_results.json"
    contenders_file.write_text(
        json.dumps({"contenders": contenders}, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    if resume and results_file.exists():
        print(f"[py] skipping {tag} (resume)", flush=True)
        return contenders_file, results_file, json.loads(results_file.read_text(encoding="utf-8"))["matchups"]

    n_pairs = len(contenders) * (len(contenders) - 1) // 2
    chunk_total = max(1, min(workers, n_pairs))
    chunk_files = [out_dir / f"{tag}_chunk_{i}.json" for i in range(chunk_total)]

    def _run_chunk(i: int) -> None:
        if resume and chunk_files[i].exists():
            return
        run_node(
            [
                "--mode",
                "round-robin",
                "--contenders",
                str(contenders_file),
                "--out",
                str(chunk_files[i]),
                "--pairs",
                str(pairs),
                "--chunk-idx",
                str(i),
                "--chunk-total",
                str(chunk_total),
                "--seed",
                str(seed),
                "--agent",
                agent,
            ],
            skip_build=True,
            label=f"{tag}[{i+1}/{chunk_total}]",
        )

    with concurrent.futures.ThreadPoolExecutor(max_workers=chunk_total) as ex:
        futs = [ex.submit(_run_chunk, i) for i in range(chunk_total)]
        for f in futs:
            f.result()

    matchups = merge_chunks(chunk_files, results_file, agent=agent, pairs=pairs)
    return contenders_file, results_file, matchups


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--pop", type=int, default=16)
    ap.add_argument("--gens", type=int, default=8)
    ap.add_argument("--evo-pairs", type=int, default=6)
    ap.add_argument("--land-pairs", type=int, default=3)
    ap.add_argument("--grand-pairs", type=int, default=2)
    ap.add_argument("--human-screen-pairs", type=int, default=1)
    ap.add_argument("--dir", type=Path, default=DEFAULT_SCRATCH)
    ap.add_argument("--out", type=Path, default=ROOT / "tools" / "master-koth-798.json")
    ap.add_argument("--resume", action="store_true")
    args = ap.parse_args()

    out_dir: Path = args.dir
    out_dir.mkdir(parents=True, exist_ok=True)
    t_all = time.time()

    print(f"=== Master KOTH 798 (workers={args.workers}, dir={out_dir}) ===", flush=True)

    # Pre-bundle once before spawning parallel workers.
    print("[py] pre-bundling koth-master.ts...", flush=True)
    env = os.environ.copy()
    env["RL_SCRATCH_DIR"] = DEFAULT_RL_SCRATCH
    env["RL_SKIP_BUILD"] = "0"
    # Running with no valid mode exits non-zero only after building; instead use esbuild via tiny --mode evolve check?
    # Better: invoke node script directly with an existing tiny report? No, just allow one evolve call with skip_build=False first!
    # Run the first missing family with skip_build=False, then all remaining in parallel with skip_build=True.
    first_build_family = None
    for fam in FAMILIES:
        fp = out_dir / f"evo_{fam}.json"
        if not (args.resume and fp.exists()):
            first_build_family = fam
            break

    # Phase A: Parallel Evolution across 8 families (NN-Only 0-ply int8).
    print("\n--- PHASE A: Evolution (8 families, NN-Only 0-ply int8) ---", flush=True)
    if first_build_family is not None:
        # Build bundle by running first family synchronously once (avoids parallel esbuild races),
        # or if >1 workers run remaining 7 in parallel. Wait: better to run a fast pre-bundle of esbuild only?
        # Even simpler: running `first_build_family` takes ~1-2 min solo, or we can run it in a 1-chunk test.
        # Let's just pre-bundle by calling run-rl-tool.mjs with an invalid mode and ignore exit code after checking bundle exists.
        bundle_path = Path(DEFAULT_RL_SCRATCH) / "bundles" / "koth-master.bundle.mjs"
        if bundle_path.exists():
            bundle_path.unlink()
        pre = subprocess.run(["node", str(RUNNER), SCRIPT], cwd=str(ROOT), env=env, capture_output=True, text=True)
        if not bundle_path.exists():
            raise RuntimeError(f"Bundle was not created at {bundle_path}\nstdout: {pre.stdout}\nstderr: {pre.stderr}")
        print(f"[py] bundle ready: {bundle_path}", flush=True)

    def _run_evolve(fam: str) -> None:
        fp = out_dir / f"evo_{fam}.json"
        if args.resume and fp.exists():
            print(f"[py] skipping evo_{fam} (resume)", flush=True)
            return
        run_node(
            [
                "--mode",
                "evolve",
                "--land",
                fam,
                "--out",
                str(fp),
                "--pop",
                str(args.pop),
                "--gens",
                str(args.gens),
                "--pairs",
                str(args.evo_pairs),
            ],
            skip_build=True,
            label=f"evo_{fam}",
        )

    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = [ex.submit(_run_evolve, fam) for fam in FAMILIES]
        for f in futs:
            f.result()

    # Load finalists from all 8 families.
    family_finalists: dict[str, list[dict]] = {}
    for fam in FAMILIES:
        data = json.loads((out_dir / f"evo_{fam}.json").read_text(encoding="utf-8"))
        family_finalists[fam] = data["finalists"]

    # Phase B: 7 Land Finals under FULL Master Hybrid (NN + 1.5-ply, w=70).
    print("\n--- PHASE B: 7 Land Finals + Human Meta Screen (FULL Master Hybrid) ---", flush=True)
    land_champions: list[dict] = []
    for lt in LAND_TYPES:
        contenders = family_finalists[lt]
        _, _, matchups = run_parallel_round_robin(
            tag=f"land_final_{lt}",
            contenders=contenders,
            out_dir=out_dir,
            pairs=args.land_pairs,
            workers=min(args.workers, 6),
            seed=11000 + LAND_TYPES.index(lt) * 313,
            agent="hybrid",
            resume=args.resume,
        )
        ranked = standings_from_matchups(contenders, matchups)
        champ, wr, wins = ranked[0]
        print(f"  [land:{lt}] champion={champ['id']} ({champ['heroId']}) wr={wr*100:.1f}% ({wins}W)", flush=True)
        champ_copy = dict(champ)
        champ_copy["source"] = f"champ:{lt}"
        land_champions.append(champ_copy)

    # Pick top 3 Open Wildcards (evolved from open pool).
    open_finalists = family_finalists["open"][:3]
    for i, wc in enumerate(open_finalists):
        wc["source"] = f"wildcard:{i+1}"

    # Screen valid human decks to pick the 4 strongest under Master Hybrid.
    human_raw = json.loads((ROOT / "tools" / "human-benchmark-decks.json").read_text(encoding="utf-8"))["decks"]
    # Skip decks that reference deleted Halloween cards (check against catalog generated cards.json).
    valid_card_ids = {c["id"] for c in json.loads((ROOT / "packages" / "content" / "src" / "generated" / "cards.json").read_text(encoding="utf-8"))}
    valid_humans = [
        {
            "id": hd["id"],
            "name": hd["name"],
            "source": "human",
            "heroId": hd["heroId"],
            "lands": hd["lands"],
            "cards": hd["cards"],
        }
        for hd in human_raw
        if len(hd["cards"]) == 40 and all(cid in valid_card_ids for cid in hd["cards"])
    ]
    print(f"[py] valid non-Halloween human decks: {len(valid_humans)} ({[h['id'] for h in valid_humans]})", flush=True)

    if len(valid_humans) > 4:
        _, _, h_matchups = run_parallel_round_robin(
            tag="human_screen",
            contenders=valid_humans,
            out_dir=out_dir,
            pairs=args.human_screen_pairs,
            workers=min(args.workers, 6),
            seed=19001,
            agent="hybrid",
            resume=args.resume,
        )
        h_ranked = standings_from_matchups(valid_humans, h_matchups)
        top_humans = [x[0] for x in h_ranked[:4]]
        print(
            "  [human screen] " + ", ".join(f"{c['id']}={wr*100:.0f}%" for c, wr, _ in h_ranked),
            flush=True,
        )
    else:
        top_humans = valid_humans[:4]

    # Phase C: 14-deck Global Grand Finals (7 Land Champions + 3 Open Wildcards + 4 Human Meta).
    grand_contenders = land_champions + open_finalists + top_humans
    print(f"\n--- PHASE C: Grand Finals ({len(grand_contenders)} decks, pairs={args.grand_pairs}, FULL Master Hybrid) ---", flush=True)
    run_parallel_round_robin(
        tag="grand",
        contenders=grand_contenders,
        out_dir=out_dir,
        pairs=args.grand_pairs,
        workers=args.workers,
        seed=27001,
        agent="hybrid",
        resume=args.resume,
    )

    # Phase D: Generate verified report.
    print("\n--- PHASE D: Report & Link Verification ---", flush=True)
    run_node(
        ["--mode", "report", "--dir", str(out_dir), "--out", str(args.out)],
        skip_build=True,
        label="report",
    )
    print(f"\n=== ALL DONE in {(time.time() - t_all)/60:.1f} min ===", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
