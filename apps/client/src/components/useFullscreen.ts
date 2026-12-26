import { useCallback, useEffect, useState } from 'react';

interface FullscreenDoc extends Document {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface FullscreenEl extends HTMLElement {
  webkitRequestFullscreen?: (options?: FullscreenOptions) => Promise<void> | void;
}

function getFullscreenElement(): Element | null {
  if (typeof document === 'undefined') return null;
  const doc = document as FullscreenDoc;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

function isFullscreenSupported(): boolean {
  if (typeof document === 'undefined') return false;
  const el = document.documentElement as FullscreenEl;
  return typeof el.requestFullscreen === 'function' || typeof el.webkitRequestFullscreen === 'function';
}

/** Optional Fullscreen API helper (hides Android status bar & browser chrome on tap). */
export function useFullscreen() {
  const [supported] = useState<boolean>(() => isFullscreenSupported());
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => Boolean(getFullscreenElement()));

  useEffect(() => {
    if (!supported || typeof document === 'undefined') return;
    const onChange = () => setIsFullscreen(Boolean(getFullscreenElement()));
    document.addEventListener('fullscreenchange', onChange);
    document.addEventListener('webkitfullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      document.removeEventListener('webkitfullscreenchange', onChange);
    };
  }, [supported]);

  const toggle = useCallback(() => {
    if (typeof document === 'undefined') return;
    const doc = document as FullscreenDoc;
    const el = document.documentElement as FullscreenEl;
    if (getFullscreenElement()) {
      const exit = doc.exitFullscreen?.() ?? doc.webkitExitFullscreen?.();
      Promise.resolve(exit).catch(() => {});
      return;
    }
    try {
      const req = el.requestFullscreen
        ? el.requestFullscreen({ navigationUI: 'hide' })
        : el.webkitRequestFullscreen?.();
      Promise.resolve(req).catch(() => {});
    } catch {
      // ignore unsupported options or user gesture errors
    }
  }, []);

  return { supported, isFullscreen, toggle };
}
