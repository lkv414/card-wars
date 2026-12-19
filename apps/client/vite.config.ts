import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
} from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const here = fileURLToPath(new URL('.', import.meta.url));
const contentDir = resolve(here, '../../content');
const distDir = resolve(here, 'dist');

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
      // Clean stale bundle artifacts without wiping dist/content so incremental builds skip copying ~1,900 assets.
      if (!existsSync(distDir)) return;
      for (const entry of readdirSync(distDir)) {
        if (entry === 'content') continue;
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
    },
  };
}

export default defineConfig({
  plugins: [react(), contentAssets()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/ws': { target: 'http://127.0.0.1:8787', ws: true },
      '/health': { target: 'http://127.0.0.1:8787' },
      '/version': { target: 'http://127.0.0.1:8787' },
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
          if (norm.includes('node_modules/zod')) {
            return 'zod';
          }
        },
      },
    },
  },
});
