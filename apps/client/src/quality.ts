import { create } from 'zustand';

export type Quality = 'low' | 'high';

function safeGetItem(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeSetItem(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  } catch {
    // ignore storage quota/privacy errors
  }
}

export const useQuality = create<{ quality: Quality }>(() => ({
  quality: (safeGetItem('cw-quality') as Quality) ?? 'high',
}));

export function setQuality(quality: Quality): void {
  safeSetItem('cw-quality', quality);
  useQuality.setState({ quality });
}
