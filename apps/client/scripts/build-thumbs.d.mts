export interface BuildThumbsOptions {
  contentDir?: string;
  cacheDir?: string;
  concurrency?: number;
  silent?: boolean;
}

export interface BuildThumbsResult {
  count: number;
  generated: number;
  skipped: number;
  failed: number;
  totalThumbBytes: number;
  totalLqipBytes: number;
  elapsedMs: number;
}

export function buildThumbs(options?: BuildThumbsOptions): Promise<BuildThumbsResult>;
