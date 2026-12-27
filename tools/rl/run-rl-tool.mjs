import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..');
const require = createRequire(import.meta.url);

function loadEsbuild() {
  try {
    return require('esbuild');
  } catch {
    const pnpmDir = path.join(ROOT, 'node_modules', '.pnpm');
    const entries = fs.readdirSync(pnpmDir).filter((name) => name.startsWith('esbuild@'));
    for (const entry of entries) {
      const candidate = path.join(pnpmDir, entry, 'node_modules', 'esbuild');
      if (fs.existsSync(candidate)) return require(candidate);
    }
    throw new Error('Could not locate esbuild in node_modules or node_modules/.pnpm');
  }
}

const [, , entryArg, ...restArgs] = process.argv;
if (!entryArg) {
  console.error('Usage: node tools/rl/run-rl-tool.mjs <script.ts> [args...]');
  process.exit(1);
}

const entryPath = path.isAbsolute(entryArg) ? entryArg : path.join(__dirname, entryArg);
if (!fs.existsSync(entryPath)) {
  console.error(`Entry file not found: ${entryPath}`);
  process.exit(1);
}

const SCRATCH_DIR =
  process.env.RL_SCRATCH_DIR ||
  'C:\\Users\\dankk\\.gemini\\antigravity\\brain\\6134c6c1-e95c-431b-89e1-5bf3f40cbeab\\scratch\\rl-runs';
const BUNDLE_DIR = path.join(SCRATCH_DIR, 'bundles');
fs.mkdirSync(BUNDLE_DIR, { recursive: true });

const baseName = path.basename(entryPath, path.extname(entryPath));
const outFile = path.join(BUNDLE_DIR, `${baseName}.bundle.mjs`);

const skipBuild = process.env.RL_SKIP_BUILD === '1' && fs.existsSync(outFile);
if (!skipBuild) {
  const esbuild = loadEsbuild();
  await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: outFile,
    alias: {
      '@card-wars/domain': path.join(ROOT, 'packages', 'domain', 'src', 'index.ts'),
      '@card-wars/domain/deck': path.join(ROOT, 'packages', 'domain', 'src', 'deck.ts'),
      '@card-wars/application': path.join(ROOT, 'packages', 'application', 'src', 'index.ts'),
      '@card-wars/protocol': path.join(ROOT, 'packages', 'protocol', 'src', 'index.ts'),
      '@card-wars/content': path.join(ROOT, 'packages', 'content', 'src', 'index.ts'),
    },
    logLevel: 'warning',
  });
}

const run = spawnSync(process.execPath, [outFile, ...restArgs], {
  cwd: ROOT,
  env: { ...process.env, RL_SCRATCH_DIR: SCRATCH_DIR },
  stdio: 'inherit',
});
process.exit(run.status ?? 1);
