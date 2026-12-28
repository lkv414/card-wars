import { Smartphone, X } from 'lucide-react';
import { Button } from '../v4/shared/ui';
import { IosInstallModal } from './IosInstallModal';
import { usePwaInstall } from './usePwaInstall';

export function PwaInstallPrompt() {
  const {
    canInstall,
    isInstalled,
    showBanner,
    isIosModalOpen,
    promptInstall,
    dismissBanner,
    closeIosModal,
  } = usePwaInstall();

  if (isInstalled) return null;

  return (
    <>
      {showBanner && canInstall && (
        <aside
          aria-label="Предложение установить приложение"
          className="fixed bottom-3 left-1/2 z-40 flex w-[min(94vw,520px)] -translate-x-1/2 items-center justify-between gap-3 rounded-xl border border-cw-border-strong bg-cw-surface-container/95 p-3 text-cw-text shadow-cw-panel backdrop-blur-xs"
        >
          <div className="flex min-w-0 items-center gap-3">
            <img
              src="/icons/icon.svg"
              alt="Card Wars"
              width={40}
              height={40}
              className="h-10 w-10 shrink-0 rounded-lg"
            />
            <div className="min-w-0">
              <div className="truncate font-display text-sm font-bold text-cw-text">
                Card Wars
              </div>
              <div className="truncate text-xs text-cw-text-muted">
                Полный экран и офлайн-режим с ботами
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <Button variant="primary" size="sm" onClick={promptInstall}>
              Установить
            </Button>
            <button
              type="button"
              aria-label="Скрыть напоминание"
              onClick={dismissBanner}
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-cw-text-muted hover:bg-cw-secondary hover:text-cw-text cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </aside>
      )}

      <IosInstallModal isOpen={isIosModalOpen} onClose={closeIosModal} />
    </>
  );
}

export function PwaInstallButton({ className }: { className?: string }) {
  const { canInstall, isInstalled, promptInstall } = usePwaInstall();
  if (!canInstall || isInstalled) return null;
  return (
    <Button variant="secondary" size="sm" className={className} onClick={promptInstall}>
      <Smartphone className="h-4 w-4" aria-hidden="true" />
      Установить игру
    </Button>
  );
}
