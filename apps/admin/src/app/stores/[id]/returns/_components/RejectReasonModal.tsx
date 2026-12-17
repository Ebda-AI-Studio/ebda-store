'use client';

import { useEffect, useState } from 'react';
import { Modal } from '@ebda/ui';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { TEXTAREA_CLASSES } from '@/components/ui/tokens';

interface RejectReasonModalProps {
  open: boolean;
  onConfirm: (reason: string) => void;
  onClose: () => void;
  isLoading?: boolean;
  /** `cancel` = RETURN-CANCEL-1216 wording (nothing is refunded, no stock moves) */
  kind?: 'reject' | 'cancel';
}

/**
 * Free-text reason input for rejecting a return. Replaces the native
 * window.prompt() that was previously used. The parent owns the open state
 * and resolves the reason promise via onConfirm/onClose.
 */
export function RejectReasonModal({
  open,
  onConfirm,
  onClose,
  isLoading = false,
  kind = 'reject',
}: RejectReasonModalProps) {
  const t = useT('returns.modal');
  const [reason, setReason] = useState('');

  // Reset the textarea each time the modal is opened so a stale value from a
  // previous interaction doesn't carry over.
  useEffect(() => {
    if (open) {
      setReason('');
    }
  }, [open]);

  const submit = () => {
    const trimmed = reason.trim();
    if (!trimmed) return;
    onConfirm(trimmed);
  };

  return (
    <Modal isOpen={open} onClose={onClose} title={t(`${kind}Title`)} size="md">
      <div className="space-y-4">
        {kind === 'cancel' && <p className="text-sm text-muted-foreground">{t('cancelHint')}</p>}
        <label className="block text-sm font-medium text-foreground">
          {t(`${kind}Label`)}
          <textarea
            value={reason}
            onChange={e => setReason(e.target.value)}
            placeholder={t(`${kind}Placeholder`)}
            rows={4}
            className={`${TEXTAREA_CLASSES} mt-1`}
            autoFocus
          />
        </label>
      </div>
      <div className="mt-6 flex justify-end gap-3">
        <Button variant="outline" onClick={onClose} disabled={isLoading}>
          {t('cancel')}
        </Button>
        <Button
          variant="destructive"
          onClick={submit}
          disabled={isLoading || !reason.trim()}
          isLoading={isLoading}
        >
          {t(`${kind}Confirm`)}
        </Button>
      </div>
    </Modal>
  );
}
