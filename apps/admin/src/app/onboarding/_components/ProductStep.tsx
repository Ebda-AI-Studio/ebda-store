'use client';

import { useEffect, useState } from 'react';
import { Input } from '@ebda/ui';
import { Button } from '@/components/ui/Button';
import { ImageUpload } from '../../../components/ImageUpload';
import { adminUiLocale, apiPost } from '../../../lib/api';
import { egpToPiastres } from '../../../lib/onboarding-validation';
import { useT } from '@/i18n/useT';
import { useInlineFormGuard } from '@/hooks/useInlineFormGuard';
import { StepFrame } from './StepFrame';

export function ProductStep({
  storeId,
  addedCount: initialCount,
  onBack,
  onAdded,
  onDone,
}: {
  storeId: string;
  addedCount: number;
  onBack: () => void;
  /** A product was saved; the new total. */
  onAdded: (total: number) => void;
  /** Continue to the next step. */
  onDone: () => void;
}) {
  const t = useT('onboarding.flow.product');
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [stock, setStock] = useState('10');
  const [photo, setPhoto] = useState('');
  // A half-typed product is protected on Back, a link click and closing the tab; an empty or saved form is clean.
  const { markClean } = useInlineFormGuard(true, { name, price, stock, photo });
  const [errors, setErrors] = useState<{ name?: string; price?: string; stock?: string }>({});
  const [formError, setFormError] = useState('');
  const [adding, setAdding] = useState(false);
  const [addedCount, setAddedCount] = useState(initialCount);
  const [justAdded, setJustAdded] = useState('');
  // After a successful add the form is the saved state again, whatever stock the merchant keeps for the next product. Done
  // in an effect so the snapshot is taken from the render AFTER the fields were emptied, not from the one that sent the request.
  const [saves, setSaves] = useState(0);
  useEffect(() => {
    if (saves > 0) markClean();
  }, [saves, markClean]);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');
    const piastres = egpToPiastres(price);
    const next = {
      name: name.trim() ? undefined : t('nameRequired'),
      price: piastres ? undefined : t('priceInvalid'),
      stock: /^\d{1,6}$/.test(stock.trim()) ? undefined : t('stockInvalid'),
    };
    setErrors(next);
    if (next.name || next.price || next.stock || !piastres) return;

    setAdding(true);
    const { error } = await apiPost(`/api/v1/stores/${storeId}/products`, {
      // One field, typed in the admin's language: say which, so an Arabic name is stored as the Arabic name and the AI
      // fills the English one (never the reverse; 2026-11-10 swapped pair, Ruling NAME-PAIR-1).
      name: name.trim(),
      sourceLang: adminUiLocale(),
      price: piastres,
      // New products from onboarding go live with the store.
      status: 'active',
      inventory: Number(stock.trim()),
      ...(photo ? { images: [{ url: photo }] } : {}),
    });
    setAdding(false);
    if (error) {
      setFormError(error.code === 'PLAN_LIMIT_REACHED' ? t('limit') : t('addFailed'));
      return;
    }
    setJustAdded(name.trim());
    setName('');
    setPrice('');
    setPhoto('');
    setAddedCount(addedCount + 1);
    setSaves(n => n + 1);
    onAdded(addedCount + 1);
  }

  return (
    <StepFrame
      step="product"
      onBack={onBack}
      primary={{ onClick: onDone, disabled: addedCount === 0 }}
      secondary={
        addedCount === 0 ? (
          <Button type="button" variant="ghost" size="lg" onClick={onDone}>
            {t('later')}
          </Button>
        ) : undefined
      }
    >
      <form onSubmit={handleAdd} className="space-y-4" noValidate>
        {formError && (
          <div
            role="alert"
            className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive-ink"
          >
            {formError}
          </div>
        )}
        {justAdded && (
          <p role="status" className="rounded-lg bg-success/10 p-3 text-sm text-success-ink">
            {t('added', { name: justAdded })}
          </p>
        )}
        <Input
          id="product-name"
          label={t('name')}
          value={name}
          onChange={e => {
            setName(e.target.value);
            setErrors(prev => ({ ...prev, name: undefined }));
          }}
          placeholder={t('namePlaceholder')}
          error={errors.name}
        />
        <Input
          id="product-price"
          label={t('price')}
          dir="ltr"
          inputMode="decimal"
          value={price}
          onChange={e => {
            setPrice(e.target.value);
            setErrors(prev => ({ ...prev, price: undefined }));
          }}
          placeholder={t('pricePlaceholder')}
          error={errors.price}
        />
        <Input
          id="product-stock"
          label={t('stock')}
          dir="ltr"
          inputMode="numeric"
          value={stock}
          onChange={e => {
            setStock(e.target.value);
            setErrors(prev => ({ ...prev, stock: undefined }));
          }}
          error={errors.stock}
        />
        <ImageUpload
          label={t('photo')}
          value={photo}
          onUpload={setPhoto}
          onRemove={() => setPhoto('')}
          folder="products"
          storeId={storeId}
          aspectRatio="1/1"
        />
        <Button type="submit" variant="outline" className="w-full" disabled={adding}>
          {adding ? t('adding') : t('add')}
        </Button>
      </form>
    </StepFrame>
  );
}
