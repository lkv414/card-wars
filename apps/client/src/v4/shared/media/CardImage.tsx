import { useEffect, useState, type ReactNode } from 'react';
import { cn } from '../ui/cn';
import { decodeImage, isImageDecoded, toLqipUrl, toThumbUrl } from './imageCache';

export interface CardImageProps {
  src?: string;
  alt: string;
  quality?: 'thumb' | 'full';
  className?: string;
  imgClassName?: string;
  priority?: boolean;
  fallback?: ReactNode;
}

/**
 * Progressive blur-up card artwork component:
 * - In `thumb` mode: shows instant blurred LQIP while decoding the 260px WebP thumbnail,
 *   then swaps sharply with zero scanline striping.
 * - In `full` mode: shows the lightweight thumbnail immediately while decoding the HD scan,
 *   then cross-fades smoothly.
 * - Already-decoded URLs mount at full sharpness immediately (0ms, no blur flash).
 */
export function CardImage({
  src,
  alt,
  quality = 'thumb',
  className,
  imgClassName,
  priority = false,
  fallback,
}: CardImageProps) {
  const thumbUrl = src ? toThumbUrl(src) : '';
  const lqipUrl = src ? toLqipUrl(src) : '';
  const primaryTarget = src ? (quality === 'full' ? src : thumbUrl) : '';
  const previewUrl = src ? (quality === 'full' ? (thumbUrl !== src ? thumbUrl : lqipUrl) : lqipUrl) : '';

  const [readyUrl, setReadyUrl] = useState<string | null>(() =>
    primaryTarget && isImageDecoded(primaryTarget) ? primaryTarget : null,
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (!src || !primaryTarget) {
      setReadyUrl(null);
      return;
    }

    if (isImageDecoded(primaryTarget)) {
      setReadyUrl(primaryTarget);
      return;
    }

    let cancelled = false;
    setReadyUrl(null);

    decodeImage(primaryTarget).then((ok) => {
      if (cancelled) return;
      if (ok) {
        setReadyUrl(primaryTarget);
        return;
      }
      // If lightweight thumbnail is unavailable, fall back cleanly to the original scan URL.
      if (primaryTarget !== src) {
        decodeImage(src).then((origOk) => {
          if (cancelled) return;
          if (origOk) setReadyUrl(src);
          else setFailed(true);
        });
      } else {
        setFailed(true);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [src, primaryTarget]);

  if (!src || failed) {
    return (
      <div
        className={cn(
          'relative overflow-hidden bg-cw-surface-input flex items-center justify-center',
          className,
        )}
      >
        {fallback ?? null}
      </div>
    );
  }

  const isSharp = readyUrl !== null;
  const showPreview = !isSharp && Boolean(previewUrl) && previewUrl !== primaryTarget;

  return (
    <div className={cn('relative overflow-hidden bg-cw-surface-input', className)}>
      {showPreview && (
        <img
          src={previewUrl}
          alt=""
          aria-hidden="true"
          decoding="async"
          draggable={false}
          className={cn(
            'absolute inset-0 h-full w-full object-cover scale-[1.06] blur-[10px] pointer-events-none select-none',
            imgClassName,
          )}
        />
      )}
      {isSharp && (
        <img
          src={readyUrl}
          alt={alt}
          decoding="async"
          fetchPriority={priority ? 'high' : undefined}
          draggable={false}
          className={cn(
            'h-full w-full object-cover transition-opacity duration-200 ease-out opacity-100 select-none',
            imgClassName,
          )}
        />
      )}
    </div>
  );
}
