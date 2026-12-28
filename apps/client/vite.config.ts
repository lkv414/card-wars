import { execSync } from 'node:child_process';
import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';
import { buildThumbs } from './scripts/build-thumbs.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = resolve(here, '../..');
const contentDir = resolve(here, '../../content');
const thumbsCacheDir = resolve(here, '.cache/thumbs');
const distDir = resolve(here, 'dist');

interface BuildMeta {
  appVersion: string;
  buildTime: string;
  gitCommit: string;
}

function resolveBuildMeta(): BuildMeta {
  let major = 3;
  let minor = 1;
  let patch = 0;
  try {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { version?: string };
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(pkg.version ?? '3.1.0');
    if (m) {
      major = Number(m[1]);
      minor = Number(m[2]);
      patch = Number(m[3]);
    }
  } catch {
    // keep defaults
  }

  let commitCount: number | null = null;
  let gitCommit = 'unknown';
  try {
    try {
      const isShallow =
        execSync('git rev-parse --is-shallow-repository', { cwd: repoRoot, encoding: 'utf8' }).trim() === 'true';
      if (isShallow) {
        try {
          execSync('git fetch --unshallow', { cwd: repoRoot, stdio: 'ignore' });
        } catch {
          // ignore offline or restricted fetch in shallow CI clones
        }
      }
    } catch {
      // ignore
    }
    const rawCount = Number(execSync('git rev-list --count HEAD', { cwd: repoRoot, encoding: 'utf8' }).trim());
    if (Number.isFinite(rawCount) && rawCount > 0) commitCount = rawCount;
    gitCommit = execSync('git rev-parse --short HEAD', { cwd: repoRoot, encoding: 'utf8' }).trim() || 'unknown';
  } catch {
    // ignore when git is unavailable
  }

  const resolvedPatch = commitCount !== null && commitCount > 0 ? Math.max(patch, commitCount) : patch;
  return {
    appVersion: `v${major}.${minor}.${resolvedPatch}`,
    buildTime: new Date().toISOString(),
    gitCommit,
  };
}

const buildMeta = resolveBuildMeta();

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
};

/** Incrementally sync a file or directory so unchanged content assets are not rewritten every build. */
function syncPath(source: string, target: string): void {
  const srcStat = statSync(source);
  if (!srcStat.isDirectory()) {
    if (extname(source).toLowerCase() === '.json') {
      if (existsSync(target)) rmSync(target, { force: true });
      return;
    }
    const srcMtime = Math.trunc(srcStat.mtimeMs);
    const tgtStat = existsSync(target) ? statSync(target) : null;
    if (tgtStat && !tgtStat.isDirectory() && tgtStat.size === srcStat.size && Math.trunc(tgtStat.mtimeMs) === srcMtime) {
      return;
    }
    copyFileSync(source, target);
    utimesSync(target, srcStat.atime, srcStat.mtime);
    return;
  }

  mkdirSync(target, { recursive: true });
  const srcEntries = readdirSync(source, { withFileTypes: true });
  const expected = new Set(
    srcEntries
      .filter((e) => e.isDirectory() || extname(e.name).toLowerCase() !== '.json')
      .map((e) => e.name),
  );
  for (const existing of readdirSync(target, { withFileTypes: true })) {
    if (!expected.has(existing.name)) {
      rmSync(join(target, existing.name), { recursive: true, force: true });
    }
  }
  for (const entry of srcEntries) {
    if (entry.isFile() && extname(entry.name).toLowerCase() === '.json') continue;
    const srcChild = join(source, entry.name);
    const tgtChild = join(target, entry.name);
    if (entry.isDirectory()) {
      syncPath(srcChild, tgtChild);
    } else if (entry.isFile()) {
      syncPath(srcChild, tgtChild);
    }
  }
}

// Serves the repo-root content/ to the client: middleware in dev, incrementally synced art in build.
function contentAssets(): Plugin {
  return {
    name: 'card-wars-content-assets',
    configureServer(server) {
      server.middlewares.use('/content', (req, res) => {
        const urlPath = decodeURIComponent((req.url ?? '').split('?')[0] ?? '');
        const filePath = resolve(join(contentDir, urlPath));
        if (!filePath.startsWith(contentDir + sep)) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }
        if (!existsSync(filePath) || !statSync(filePath).isFile()) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }
        res.setHeader('Content-Type', MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        createReadStream(filePath).pipe(res);
      });
    },
    buildStart() {
      // Clean stale bundle artifacts without wiping dist/content or dist/content-thumbs so incremental builds stay fast.
      if (!existsSync(distDir)) return;
      for (const entry of readdirSync(distDir)) {
        if (entry === 'content' || entry === 'content-thumbs') continue;
        rmSync(join(distDir, entry), { recursive: true, force: true });
      }
    },
    closeBundle() {
      // Card scans, hero portraits, and land tiles are served as static assets (docs/UI-3D.md, docs/UI.md).
      const targets = ['cards', 'heroes', 'lands', 'other'];
      const distContent = join(distDir, 'content');
      mkdirSync(distContent, { recursive: true });
      for (const staleJson of ['index.json', 'index.min.json']) {
        const stalePath = join(distContent, staleJson);
        if (existsSync(stalePath)) rmSync(stalePath, { force: true });
      }
      for (const t of targets) {
        const source = join(contentDir, t);
        const target = join(distContent, t);
        if (existsSync(source)) syncPath(source, target);
      }

      const distSwPath = join(distDir, 'sw.js');
      if (existsSync(distSwPath)) {
        const swContent = readFileSync(distSwPath, 'utf8');
        const nextSw = swContent.replace(
          /const CACHE_VERSION = ['"][^'"]+['"];/,
          `const CACHE_VERSION = '${buildMeta.appVersion}';`,
        );
        if (nextSw !== swContent) {
          writeFileSync(distSwPath, nextSw, 'utf8');
        }
      }
    },
  };
}

// Strictly local Vite dev middleware for Design Lab (`GET/POST /__dev/tokens`).
function designLabTokens(): Plugin {
  const tokensPath = resolve(here, 'src/styles/tokens.css');
  const KEY_RE = /^--(cw|ui|space|scrollbar|hud)-[a-z0-9-]+$/;
  const VAL_RE = /^[#a-zA-Z0-9(),.%'"\s/_-]+$/;
  const isLoopback = (addr: string | undefined) =>
    addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';

  return {
    name: 'card-wars-design-lab-tokens',
    configureServer(server) {
      server.middlewares.use('/__dev/tokens', (req, res) => {
        if (!isLoopback(req.socket.remoteAddress)) {
          res.statusCode = 403;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ ok: false, error: 'Forbidden' }));
          return;
        }
        if (req.method === 'GET') {
          const css = readFileSync(tokensPath, 'utf8');
          const tokens: Record<string, string> = {};
          const declRe = /(--(?:cw|ui|space|scrollbar|hud)-[a-z0-9-]+)\s*:\s*([^;]+);/g;
          let m: RegExpExecArray | null;
          while ((m = declRe.exec(css)) !== null) {
            tokens[m[1]!] = m[2]!.trim();
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ ok: true, writable: true, tokens }));
          return;
        }
        if (req.method === 'POST') {
          let body = '';
          let tooLarge = false;
          req.on('data', (chunk: Buffer | string) => {
            body += String(chunk);
            if (body.length > 32_768) {
              tooLarge = true;
              req.destroy();
            }
          });
          req.on('end', () => {
            if (tooLarge) {
              res.statusCode = 413;
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.end(JSON.stringify({ ok: false, error: 'Payload too large' }));
              return;
            }
            try {
              const parsed = JSON.parse(body) as { tokens?: Record<string, unknown> };
              if (!parsed || typeof parsed.tokens !== 'object' || parsed.tokens === null) {
                res.statusCode = 400;
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.end(JSON.stringify({ ok: false, error: 'Invalid tokens payload' }));
                return;
              }
              let css = readFileSync(tokensPath, 'utf8');
              const updated: string[] = [];
              for (const [key, rawVal] of Object.entries(parsed.tokens)) {
                if (typeof rawVal !== 'string') continue;
                const val = rawVal.trim();
                if (!KEY_RE.test(key) || !VAL_RE.test(val) || /url\s*\(|[<>{};]/i.test(val)) {
                  res.statusCode = 400;
                  res.setHeader('Content-Type', 'application/json; charset=utf-8');
                  res.end(JSON.stringify({ ok: false, error: `Invalid token ${key}` }));
                  return;
                }
                const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const replaceRe = new RegExp(`(${escapedKey}\\s*:\\s*)([^;]+)(;)`);
                if (replaceRe.test(css)) {
                  css = css.replace(replaceRe, `$1${val}$3`);
                  updated.push(key);
                }
              }
              if (updated.length > 0) {
                writeFileSync(tokensPath, css, 'utf8');
              }
              res.statusCode = 200;
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.end(JSON.stringify({ ok: true, updated }));
            } catch {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.end(JSON.stringify({ ok: false, error: 'Invalid JSON' }));
            }
          });
          return;
        }
        res.statusCode = 405;
        res.end('Method not allowed');
      });
    },
  };
}

// Serves generated WebP thumbnails & LQIP blur previews in dev and incrementally syncs them to dist/content-thumbs.
function contentThumbs(): Plugin {
  return {
    name: 'card-wars-content-thumbs',
    configureServer(server) {
      server.middlewares.use('/content-thumbs', (req, res) => {
        const urlPath = decodeURIComponent((req.url ?? '').split('?')[0] ?? '');
        const filePath = resolve(join(thumbsCacheDir, urlPath));
        if (!filePath.startsWith(thumbsCacheDir + sep)) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }
        if (!existsSync(filePath) || !statSync(filePath).isFile()) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }
        res.setHeader('Content-Type', MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        createReadStream(filePath).pipe(res);
      });
    },
    async closeBundle() {
      await buildThumbs({ contentDir, cacheDir: thumbsCacheDir, silent: false });
      const distThumbs = join(distDir, 'content-thumbs');
      if (existsSync(thumbsCacheDir)) {
        mkdirSync(distThumbs, { recursive: true });
        for (const sub of ['thumb', 'lqip']) {
          const srcSub = join(thumbsCacheDir, sub);
          const tgtSub = join(distThumbs, sub);
          if (existsSync(srcSub)) syncPath(srcSub, tgtSub);
        }
        const manifestSrc = join(thumbsCacheDir, 'offline-manifest.json');
        if (existsSync(manifestSrc)) {
          copyFileSync(manifestSrc, join(distThumbs, 'offline-manifest.json'));
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [tailwindcss(), react(), contentAssets(), contentThumbs(), designLabTokens()],
  resolve: {
    alias: {
      '@card-wars/bot-core': resolve(here, '../server/src'),
    },
  },
  worker: {
    format: 'es',
  },
  define: {
    __CW_APP_VERSION__: JSON.stringify(buildMeta.appVersion),
    __CW_BUILD_TIME__: JSON.stringify(buildMeta.buildTime),
    __CW_GIT_COMMIT__: JSON.stringify(buildMeta.gitCommit),
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/ws': { target: 'http://127.0.0.1:8787', ws: true },
      '/ws-sandbox': { target: 'http://127.0.0.1:8787', ws: true },
      '/health': { target: 'http://127.0.0.1:8787' },
      '/version': { target: 'http://127.0.0.1:8787' },
      '/api': { target: 'http://127.0.0.1:8787' },
    },
  },
  build: {
    emptyOutDir: false,
    reportCompressedSize: false,
    chunkSizeWarningLimit: 750,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const norm = id.replace(/\\/g, '/');
          if (
            norm.includes('node_modules/react/') ||
            norm.includes('node_modules/react-dom/') ||
            norm.includes('node_modules/scheduler/') ||
            norm.includes('node_modules/zustand/') ||
            norm.includes('node_modules/use-sync-external-store/')
          ) {
            return 'react';
          }
          if (norm.includes('node_modules/@react-three')) {
            return 'r3f';
          }
          if (norm.includes('node_modules/three')) {
            return 'three';
          }
          if (norm.includes('packages/content')) {
            return 'content';
          }
          if (norm.includes('node_modules/motion') || norm.includes('node_modules/framer-motion')) {
            return 'motion';
          }
          if (norm.includes('node_modules/@radix-ui')) {
            return 'radix';
          }
          if (norm.includes('node_modules/zod')) {
            return 'zod';
          }
        },
      },
    },
  },
});
