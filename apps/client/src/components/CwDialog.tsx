import { useEffect, useRef, type ReactNode } from 'react';
import { IconClose } from './Icons';

export interface CwDialogProps {
  /** Dialog is rendered (and shown modally) only while `open` is true. */
  open: boolean;
  /** Called on Esc, outside click, or the header close button. */
  onClose: () => void;
  /** Called once each time the dialog becomes visible (e.g. sound cue). */
  onOpen?: () => void;
  /** Header title; when omitted no header is rendered (children own the layout). */
  title?: ReactNode;
  titleId?: string;
  /** Accessible name when there is no visible title. */
  ariaLabel?: string;
  /** Extra classes appended to `cw-dialog`; defaults to the felt shell. */
  className?: string;
  /** Close when the backdrop is clicked (default true). */
  closeOnBackdrop?: boolean;
  children: ReactNode;
}

/**
 * Shared native `<dialog>` wrapper (docs/TZ-V3-TECH-DEBT.md §A2): `showModal()`
 * top-layer, Esc and backdrop close, unified header. The only `<dialog>` in the client.
 */
export function CwDialog({
  open,
  onClose,
  onOpen,
  title,
  titleId,
  ariaLabel,
  className = 'cw-felt-box',
  closeOnBackdrop = true,
  children,
}: CwDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pointerDownOutsideRef = useRef(false);
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;

  useEffect(() => {
    const el = dialogRef.current;
    if (!el || !open) return;
    if (!el.open) {
      el.showModal();
      onOpenRef.current?.();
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
      className={`cw-dialog ${className}`.trim()}
      aria-labelledby={title !== undefined ? titleId : undefined}
      aria-label={title === undefined ? ariaLabel : undefined}
      onClose={onClose}
      onPointerDown={(e) => {
        pointerDownOutsideRef.current =
          closeOnBackdrop && e.target === dialogRef.current && isOutsideDialog(e);
      }}
      onPointerUp={(e) => {
        if (pointerDownOutsideRef.current && e.target === dialogRef.current && isOutsideDialog(e)) {
          onClose();
        }
        pointerDownOutsideRef.current = false;
      }}
      {...(closeOnBackdrop ? ({ closedby: 'any' } as Record<string, string>) : {})}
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
