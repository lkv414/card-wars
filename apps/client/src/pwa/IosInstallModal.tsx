import { Button, Dialog } from '../v4/shared/ui';

interface IosInstallModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function IosInstallModal({ isOpen, onClose }: IosInstallModalProps) {
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={
        <span className="inline-flex items-center gap-2.5">
          <img src="/icons/icon.svg" alt="" width={26} height={26} aria-hidden="true" className="rounded" />
          <span>Установка на iOS</span>
        </span>
      }
      className="w-[min(92vw,420px)]"
      footer={
        <Button variant="primary" size="md" onClick={onClose}>
          Понятно
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm text-cw-text-secondary">
        <p className="m-0 text-cw-text-muted">
          Запускайте Card Wars прямо с домашнего экрана без браузерной рамки.
        </p>

        <ol className="m-0 flex flex-col gap-2.5 pl-0 list-none">
          <li className="flex items-start gap-3 rounded-lg border border-cw-border bg-cw-surface-input p-3">
            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-cw-primary text-xs font-bold text-cw-on-primary">
              1
            </span>
            <span>
              Нажмите <strong className="text-cw-text">«Поделиться»</strong> в нижней панели Safari.
            </span>
          </li>
          <li className="flex items-start gap-3 rounded-lg border border-cw-border bg-cw-surface-input p-3">
            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-cw-primary text-xs font-bold text-cw-on-primary">
              2
            </span>
            <span>
              Выберите <strong className="text-cw-text">«На экран «Домой»»</strong>.
            </span>
          </li>
          <li className="flex items-start gap-3 rounded-lg border border-cw-border bg-cw-surface-input p-3">
            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-cw-primary text-xs font-bold text-cw-on-primary">
              3
            </span>
            <span>
              Нажмите <strong className="text-cw-text">«Добавить»</strong> в правом верхнем углу.
            </span>
          </li>
        </ol>
      </div>
    </Dialog>
  );
}
