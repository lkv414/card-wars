from __future__ import annotations

import json
import os
import socket
import struct
import subprocess
import time
from typing import Dict, List, Optional


class NodeWorker:
    def __init__(
        self,
        repo_root: str,
        port: int,
        slots: int,
        seed: int,
        decks_path: str,
        deck_mode: str = "mixed",
        skip_build: bool = True,
    ) -> None:
        self.port = port
        self.slots = slots
        env = dict(os.environ)
        env["RL_SKIP_BUILD"] = "1" if skip_build else "0"
        cmd = [
            "node",
            os.path.join(repo_root, "tools", "rl", "run-rl-tool.mjs"),
            "ts-worker.ts",
            "--port",
            str(port),
            "--slots",
            str(slots),
            "--seed",
            str(seed),
            "--decks",
            decks_path,
            "--deck-mode",
            deck_mode,
        ]
        self.proc = subprocess.Popen(
            cmd,
            cwd=repo_root,
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        self.sock: Optional[socket.socket] = None
        self._connect()

    def _connect(self) -> None:
        deadline = time.time() + 25.0
        last_err: Optional[Exception] = None
        while time.time() < deadline:
            if self.proc.poll() is not None:
                err = self.proc.stderr.read().decode("utf-8", errors="replace") if self.proc.stderr else ""
                raise RuntimeError(f"ts-worker exited early ({self.proc.returncode}): {err}")
            try:
                s = socket.create_connection(("127.0.0.1", self.port), timeout=5.0)
                s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                s.settimeout(60.0)
                self.sock = s
                return
            except OSError as exc:
                last_err = exc
                time.sleep(0.15)
        raise RuntimeError(f"Timed out connecting to ts-worker on port {self.port}: {last_err}")

    def _recv_exact(self, n: int) -> bytes:
        assert self.sock is not None
        chunks: List[bytes] = []
        got = 0
        while got < n:
            part = self.sock.recv(n - got)
            if not part:
                raise ConnectionError("ts-worker closed connection unexpectedly")
            chunks.append(part)
            got += len(part)
        return b"".join(chunks)

    def call(self, payload: Dict) -> Dict:
        assert self.sock is not None
        raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self.sock.sendall(struct.pack("<I", len(raw)) + raw)
        hdr = self._recv_exact(4)
        (length,) = struct.unpack("<I", hdr)
        body = self._recv_exact(length)
        resp = json.loads(body.decode("utf-8"))
        if not resp.get("ok"):
            raise RuntimeError(f"ts-worker error: {resp}")
        return resp

    def close(self) -> None:
        if self.sock is not None:
            try:
                self.call({"op": "shutdown"})
            except Exception:
                pass
            try:
                self.sock.close()
            except Exception:
                pass
            self.sock = None
        if self.proc.poll() is None:
            try:
                self.proc.wait(timeout=3.0)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                try:
                    self.proc.wait(timeout=2.0)
                except Exception:
                    pass


def ensure_worker_bundle(repo_root: str, decks_path: str) -> None:
    """Pre-bundle ts-worker.ts once so N parallel workers start instantaneously."""
    cmd = [
        "node",
        os.path.join(repo_root, "tools", "rl", "run-rl-tool.mjs"),
        "ts-worker.ts",
        "--help-noop-build",
        "--decks",
        decks_path,
        "--port",
        "19099",
        "--slots",
        "1",
    ]
    env = dict(os.environ)
    env["RL_SKIP_BUILD"] = "0"
    p = subprocess.Popen(cmd, cwd=repo_root, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    time.sleep(0.2)
    deadline = time.time() + 15.0
    while time.time() < deadline:
        try:
            s = socket.create_connection(("127.0.0.1", 19099), timeout=1.0)
            msg = json.dumps({"op": "shutdown"}).encode("utf-8")
            s.sendall(struct.pack("<I", len(msg)) + msg)
            s.close()
            break
        except OSError:
            if p.poll() is not None:
                break
            time.sleep(0.15)
    try:
        p.wait(timeout=3.0)
    except subprocess.TimeoutExpired:
        p.kill()
