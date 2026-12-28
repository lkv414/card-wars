import { useEffect, useState } from 'react';
import { RotateCw } from 'lucide-react';

/** Pure React portrait orientation blocker rendered only during an active 3D match. */
export function OrientationGateV4() {
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(orientation: portrait) and (max-width: 760px)');
    const sync = () => setBlocked(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  if (!blocked) return null;

  return (
    <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-4 bg-cw-surface p-6 text-center text-cw-text">
      <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-cw-border-strong bg-cw-surface-container text-cw-primary">
        <RotateCw className="h-8 w-8" aria-hidden="true" />
      </div>
      <h2 className="m-0 font-display text-xl font-bold">Поверните экран горизонтально</h2>
      <p className="m-0 max-w-xs text-sm text-cw-text-secondary">
        Для удобной игры за 3D-столом и жестов с рукой требуется альбомная ориентация.
      </p>
    </div>
  );
}
