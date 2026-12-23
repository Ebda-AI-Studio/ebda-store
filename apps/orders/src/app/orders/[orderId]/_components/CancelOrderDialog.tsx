'use client';

import { Modal } from '@ebda/ui';
import { useLanguage } from '@/contexts/LanguageContext';

interface CancelOrderDialogProps {
  open: boolean;
  number: string;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * The question before "Cancel": a cancelled order cannot be brought back (`ORDER_STATUS_TRANSITIONS`), and one press used
 * to send it. Same words as the admin's cancel window.
 */
export function CancelOrderDialog({ open, number, onConfirm, onClose }: CancelOrderDialogProps) {
  const { t } = useLanguage();
  const words = t.detail.cancelDialog;
  const button =
    'inline-flex min-h-12 flex-1 items-center justify-center rounded-xl px-3 text-center text-sm font-semibold active:opacity-80';

  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      title={words.object.replace('{number}', number)}
      size="sm"
      layer="top"
    >
      <p className="text-sm text-muted-foreground">{words.consequence}</p>
      <div className="mt-4 flex gap-3">
        <button
          type="button"
          onClick={onConfirm}
          className={`${button} bg-destructive text-destructive-foreground`}
        >
          {words.confirmLabel}
        </button>
        <button
          type="button"
          onClick={onClose}
          className={`${button} border border-border bg-card text-foreground`}
        >
          {words.keepLabel}
        </button>
      </div>
    </Modal>
  );
}
