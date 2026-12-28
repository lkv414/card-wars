// CI orchestrator for server E2E smokes:
// Spawns wrangler dev on an ephemeral port with isolated persistence, waits for
// /health + /version, runs smoke.mjs & bots-smoke.mjs, and cleans up cleanly.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const serverDir = resolve(scriptDir, '..');
const clientDist = resolve(serverDir, '../client/dist');

if (!existsSync(clientDist)) {
  console.error(`Missing ${clientDist} — run "pnpm build" before smoke:ci`);
  process.exit(1);
}

const require = createRequire(join(serverDir, 'package.json'));
const wranglerPkgPath = require.resolve('wrangler/package.json');
const wranglerBin = resolve(dirname(wranglerPkgPath), 'bin/wrangler.js');

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

function runScript(scriptPath, baseUrl) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [scriptPath], {
      cwd: serverDir,
      stdio: 'inherit',
      env: { ...process.env, SMOKE_BASE: baseUrl },
    });
    child.on('error', rejectRun);
    child.on('exit', (code) => {
      if (code === 0) resolveRun();
      else rejectRun(new Error(`${scriptPath} exited with code ${code}`));
    });
  });
}

async function waitForHealth(baseUrl, devProc, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (devProc.exitCode !== null) {
      throw new Error(`wrangler dev exited prematurely with code ${devProc.exitCode}`);
    }
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok && (await res.text()) === 'ok') {
        const verRes = await fetch(`${baseUrl}/version`);
        if (verRes.ok) {
          const verJson = await verRes.json();
          if (!verJson.version) throw new Error('/version missing version field');
          console.log(`wrangler dev ready at ${baseUrl} (version=${verJson.version})`);
          return;
        }
      }
    } catch {
      // still booting
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for wrangler dev at ${baseUrl}`);
}

const port = await getFreePort();
const baseUrl = `http://127.0.0.1:${port}`;
const persistDir = mkdtempSync(join(tmpdir(), 'cw-smoke-'));

const devProc = spawn(
  process.execPath,
  [wranglerBin, 'dev', '-c', '../../wrangler.jsonc', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', persistDir, '--show-interactive-dev-session=false'],
  {
    cwd: serverDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, CI: 'true' },
  },
);

devProc.stdout.on('data', (chunk) => process.stdout.write(`[wrangler] ${chunk}`));
devProc.stderr.on('data', (chunk) => process.stderr.write(`[wrangler] ${chunk}`));

try {
  await waitForHealth(baseUrl, devProc);
  await runScript(join(scriptDir, 'smoke.mjs'), baseUrl);
  await runScript(join(scriptDir, 'bots-smoke.mjs'), baseUrl);
  console.log('\nCI SMOKE PASS');
} finally {
  if (devProc.exitCode === null) {
    devProc.kill('SIGTERM');
    await new Promise((resolveKill) => {
      const t = setTimeout(() => {
        try { devProc.kill('SIGKILL'); } catch { /* ignore */ }
        resolveKill();
      }, 3000);
      devProc.once('exit', () => {
        clearTimeout(t);
        resolveKill();
      });
    });
  }
  try {
    rmSync(persistDir, { recursive: true, force: true });
  } catch { /* ignore */ }
}
