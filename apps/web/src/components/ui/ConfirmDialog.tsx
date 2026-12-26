import { Button } from './Button';
import { useId } from 'react';
import { Dialog } from './Dialog';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
  danger?: boolean;
  returnFocus?: HTMLElement | null;
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  danger = false, returnFocus,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const descriptionId = useId();
  return (
    <Dialog open={open} onClose={onClose} returnFocus={returnFocus} title={title} descriptionId={descriptionId} maxWidthClass="max-w-[400px]">
      <div className="p-5">
        <p id={descriptionId} className="text-ui-12-5px leading-relaxed text-[var(--text-secondary)]">{description}</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} data-dialog-initial-focus>
            {cancelLabel}
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
