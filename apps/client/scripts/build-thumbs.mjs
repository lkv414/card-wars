import {
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const IMAGE_EXTS = new Set(['.webp', '.png', '.jpg', '.jpeg']);
const TARGET_DIRS = ['cards', 'heroes', 'lands'];
const THUMB_WIDTH = 260;
const THUMB_QUALITY = 76;
const LQIP_WIDTH = 24;
const LQIP_QUALITY = 42;
const DEFAULT_CONCURRENCY = 10;

function collectSourceImages(rootDir, subDir, acc = []) {
  const full = join(rootDir, subDir);
  if (!existsSync(full)) return acc;
  for (const entry of readdirSync(full, { withFileTypes: true })) {
    const relPath = join(subDir, entry.name);
    if (entry.isDirectory()) {
      collectSourceImages(rootDir, relPath, acc);
    } else if (entry.isFile() && IMAGE_EXTS.has(extname(entry.name).toLowerCase())) {
      acc.push(relPath);
    }
  }
  return acc;
}

function toWebpRel(relPath) {
  const ext = extname(relPath);
  return `${relPath.slice(0, -ext.length)}.webp`.replace(/\\/g, '/');
}

function isUpToDate(srcStat, targetPath) {
  if (!existsSync(targetPath)) return false;
  const tgtStat = statSync(targetPath);
  return tgtStat.size > 0 && Math.trunc(tgtStat.mtimeMs) === Math.trunc(srcStat.mtimeMs);
}

/**
 * Incrementally generates lightweight WebP thumbnails (260px wide) and LQIP blur previews (24px wide)
 * from `content/{cards,heroes,lands}` into `cacheDir/{thumb,lqip}` without modifying `content/`.
 */
export async function buildThumbs({
  contentDir,
  cacheDir,
  concurrency = DEFAULT_CONCURRENCY,
  silent = false,
} = {}) {
  const here = fileURLToPath(new URL('.', import.meta.url));
  const resolvedContent = contentDir ?? resolve(here, '../../../content');
  const resolvedCache = cacheDir ?? resolve(here, '../.cache/thumbs');

  const relFiles = [];
  for (const dir of TARGET_DIRS) {
    collectSourceImages(resolvedContent, dir, relFiles);
  }
  relFiles.sort();

  const thumbRoot = join(resolvedCache, 'thumb');
  const lqipRoot = join(resolvedCache, 'lqip');
  mkdirSync(thumbRoot, { recursive: true });
  mkdirSync(lqipRoot, { recursive: true });

  let generated = 0;
  let skipped = 0;
  let failed = 0;
  let totalThumbBytes = 0;
  let totalLqipBytes = 0;

  const thumbsManifest = [];
  const lqipsManifest = [];

  const startedAt = Date.now();
  let cursor = 0;

  async function worker() {
    while (cursor < relFiles.length) {
      const idx = cursor++;
      const rel = relFiles[idx];
      const srcPath = join(resolvedContent, rel);
      const srcStat = statSync(srcPath);
      const webpRel = toWebpRel(rel);

      const thumbOut = join(thumbRoot, webpRel);
      const lqipOut = join(lqipRoot, webpRel);

      thumbsManifest[idx] = `/content-thumbs/thumb/${webpRel}`;
      lqipsManifest[idx] = `/content-thumbs/lqip/${webpRel}`;

      const thumbFresh = isUpToDate(srcStat, thumbOut);
      const lqipFresh = isUpToDate(srcStat, lqipOut);

      if (thumbFresh && lqipFresh) {
        skipped += 1;
        totalThumbBytes += statSync(thumbOut).size;
        totalLqipBytes += statSync(lqipOut).size;
        continue;
      }

      try {
        mkdirSync(resolve(thumbOut, '..'), { recursive: true });
        mkdirSync(resolve(lqipOut, '..'), { recursive: true });

        if (!thumbFresh) {
          await sharp(srcPath)
            .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
            .webp({ quality: THUMB_QUALITY, effort: 4 })
            .toFile(thumbOut);
          utimesSync(thumbOut, srcStat.atime, srcStat.mtime);
        }
        if (!lqipFresh) {
          await sharp(srcPath)
            .resize({ width: LQIP_WIDTH, withoutEnlargement: true })
            .webp({ quality: LQIP_QUALITY, effort: 3 })
            .toFile(lqipOut);
          utimesSync(lqipOut, srcStat.atime, srcStat.mtime);
        }

        totalThumbBytes += statSync(thumbOut).size;
        totalLqipBytes += statSync(lqipOut).size;
        generated += 1;
      } catch (err) {
        failed += 1;
        if (!silent) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[build-thumbs] Failed ${relative(resolvedContent, srcPath)}: ${msg}`);
        }
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, Math.max(1, relFiles.length)) }, () => worker());
  await Promise.all(workers);

  const manifest = {
    version: 1,
    count: relFiles.length,
    totalThumbBytes,
    totalLqipBytes,
    thumbs: thumbsManifest.filter(Boolean),
    lqips: lqipsManifest.filter(Boolean),
  };
  writeFileSync(join(resolvedCache, 'offline-manifest.json'), JSON.stringify(manifest), 'utf8');

  const elapsedMs = Date.now() - startedAt;
  if (!silent) {
    const thumbMb = (totalThumbBytes / (1024 * 1024)).toFixed(2);
    const lqipKb = (totalLqipBytes / 1024).toFixed(1);
    const avgKb = relFiles.length > 0 ? (totalThumbBytes / relFiles.length / 1024).toFixed(1) : '0';
    console.log(
      `[build-thumbs] ${relFiles.length} assets (generated: ${generated}, cached: ${skipped}, failed: ${failed}) | thumbs: ${thumbMb} MB (avg ${avgKb} KB) | lqip: ${lqipKb} KB | ${elapsedMs}ms`,
    );
  }

  return { count: relFiles.length, generated, skipped, failed, totalThumbBytes, totalLqipBytes, elapsedMs };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  buildThumbs().then((res) => {
    if (res.failed > 0 && res.generated === 0 && res.skipped === 0) {
      process.exitCode = 1;
    }
  });
}
