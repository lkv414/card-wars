import { create } from 'zustand';

export type ToastTone = 'info' | 'success' | 'error';

export interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

interface ToastStore {
  items: ToastItem[];
  push: (message: string, tone?: ToastTone, durationMs?: number) => void;
  dismiss: (id: number) => void;
}

let seq = 1;

export const useToastStore = create<ToastStore>((set, get) => ({
  items: [],

  push: (message, tone = 'info', durationMs = 2800) => {
    const id = seq++;
    set((s) => ({
      items: [...s.items.slice(-3), { id, message, tone }],
    }));
    window.setTimeout(() => {
      if (get().items.some((t) => t.id === id)) {
        get().dismiss(id);
      }
    }, durationMs);
  },

  dismiss: (id) =>
    set((s) => ({
      items: s.items.filter((t) => t.id !== id),
    })),
}));

export function pushToast(message: string, tone: ToastTone = 'info', durationMs = 2800): void {
  useToastStore.getState().push(message, tone, durationMs);
}
