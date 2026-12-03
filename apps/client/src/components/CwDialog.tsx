import { useEffect, useRef, type ReactNode } from 'react';
import { IconClose } from './Icons';

export interface CwDialogProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  titleId?: string;
  className?: string;
  children: ReactNode;
}

export function CwDialog({
  open,
  onClose,
  title,
  titleId,
  className = '',
  children,
}: CwDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pointerDownOutsideRef = useRef(false);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [open]);

  if (!open) return null;

  const isOutsideDialog = (e: React.PointerEvent<HTMLDialogElement>) => {
    const el = dialogRef.current;
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    );
  };

  return (
    <dialog
      ref={dialogRef}
      className={`cw-dialog cw-felt-box ${className}`.trim()}
      aria-labelledby={titleId}
      onClose={onClose}
      onPointerDown={(e) => {
        pointerDownOutsideRef.current = e.target === dialogRef.current && isOutsideDialog(e);
      }}
      onPointerUp={(e) => {
        if (pointerDownOutsideRef.current && e.target === dialogRef.current && isOutsideDialog(e)) {
          onClose();
        }
        pointerDownOutsideRef.current = false;
      }}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      {title !== undefined && (
        <div className="cw-dialog__head">
          <h2 id={titleId} className="cw-ink-title">
            {title}
          </h2>
          <button
            type="button"
            className="cw-dialog__close cw-btn-3d btn-dark btn-sm"
            onClick={onClose}
            aria-label="Закрыть"
          >
            <IconClose size={14} />
          </button>
        </div>
      )}
      {children}
    </dialog>
  );
}
