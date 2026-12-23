'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale } from 'next-intl';
import { useT } from '@/i18n/useT';
import { localizeSizeHint } from '../lib/size-hint';
import { IMAGE_UPLOAD_ACCEPT } from '@ebda/shared';
import { useImageUpload } from '../hooks/useImageUpload';
import { apiDelete } from '../lib/api';
import { UploadDropzone } from './image-upload/UploadDropzone';
import { UploadPreview } from './image-upload/UploadPreview';
import { UploadProgress } from './image-upload/UploadProgress';
import { MultiImageGrid } from './image-upload/MultiImageGrid';
import { Button } from '@/components/ui/Button';
import { partitionImageFiles, type RefusedFile } from './image-upload/accept-files';

/**
 * Extract the R2 object key from a stored URL. Both the public CDN URL
 * (`*.r2.dev/<key>`) and the legacy r2.cloudflarestorage.com hostname are
 * handled. Returns null when the URL doesn't match a known R2 pattern
 * (e.g. external image URLs from a different bucket — we shouldn't try
 * to delete those).
 */
function extractR2Key(url: string | undefined | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    // r2.dev pattern: <bucket>.r2.dev/<key> — key is the full path
    if (u.hostname.endsWith('.r2.dev')) {
      return u.pathname.replace(/^\/+/, '') || null;
    }
    // r2.cloudflarestorage.com pattern: <accountId>.r2.cloudflarestorage.com/<bucket>/<key>
    // first path segment is the bucket name; key = rest
    if (u.hostname.endsWith('.r2.cloudflarestorage.com')) {
      const parts = u.pathname.replace(/^\/+/, '').split('/');
      return parts.slice(1).join('/') || null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Call the API to delete the underlying R2 object. Fire-and-forget by
 * design — if the delete fails we DON'T block the merchant's UI flow
 * because the local state (image cleared from the form) is what matters
 * for their workflow. Worst case is orphan R2 object that the per-store
 * r2-cleanup cron will sweep later. Errors logged to console only.
 */
async function deleteR2Object(url: string | undefined | null): Promise<void> {
  const key = extractR2Key(url);
  if (!key) return;
  try {
    await apiDelete(`/api/v1/uploads/${key}`);
  } catch (err) {
    console.warn('[ImageUpload] R2 delete failed (orphan will be swept later):', err);
  }
}

interface ImageUploadProps {
  value?: string;
  onUpload: (url: string) => void;
  onRemove?: () => void;
  /** Asked before anything is deleted: removing also deletes the stored file, so a later "no" is too late. */
  confirmRemove?: () => Promise<boolean>;
  /**
   * Asset folder hint. Must be one of the API's whitelisted folders:
   * `logos`, `products`, `categories`, `pages`, `branding`, `hero`, `misc`.
   * The API composes the final R2 key as `stores/<storeId>/<folder>/...`
   * when `storeId` is also supplied — do NOT bake `stores/...` into this
   * value, that double-prefixes.
   */
  folder?: string;
  /**
   * Tenant scope. When provided, uploads land under
   * `stores/<storeId>/<folder>/...` in R2. When omitted, the API falls
   * back to the legacy flat key shape (used for platform/super_admin
   * uploads).
   */
  storeId?: string;
  label?: string;
  accept?: string;
  className?: string;
  /**
   * Visual aspect ratio for the upload preview, matching the storefront
   * render. When set, both the empty dropzone AND the post-upload preview
   * render at this ratio so the merchant sees exactly how their image
   * will be cropped on the storefront. Values mirror the storefront
   * aspects per docs/superpowers/plans/2026-05-16-mobile-ui-ship.md:
   *   - '3/2'  → legacy hero desktop (recommend 1200×800)
   *   - '3/4'  → legacy portrait crop (DEPRECATED for hero — see
   *     packages/shared/src/types/image-standards.ts heroMobile, now
   *     16:9 / 1200×675 per Ahmad 2026-06-03 directive)
   *   - '1/1'  → category tile + product image (recommend 800×800 / 1000×1000)
   *   - 'free' → no aspect lock (default, legacy behavior)
   *
   * Server-side: when set to any non-'free' value, the upload pipeline
   * (apps/api/src/services/image-resize.service.ts) auto-resizes the
   * uploaded image to the recommended dimensions via sharp before saving
   * to R2 — even if the merchant uploads a wrong-aspect file.
   */
  aspectRatio?: '3/2' | '3/4' | '1/1' | 'free';
  /**
   * Optional recommended-dimensions hint shown under the dropzone, e.g.
   * "Recommended: 1200×800px (3:2 landscape)". Caller composes the
   * localized string; this just renders it.
   */
  recommendedSizeHint?: string;
  /** True while a file is uploading: a form's Save must not run then (the photo would be left out, silently). */
  onBusyChange?: (busy: boolean) => void;
}

interface MultiImageUploadProps {
  values: string[];
  onChange: (urls: string[]) => void;
  /** See {@link ImageUploadProps.folder}. */
  folder?: string;
  /** See {@link ImageUploadProps.storeId}. */
  storeId?: string;
  label?: string;
  max?: number;
  className?: string;
  /**
   * Recommended-size hint rendered under the dropzone — same prop name +
   * behavior as ImageUpload. Use `recommendedSizeText(key)` from
   * `@ebda/shared/image-standards` to stay in sync with design.md.
   */
  recommendedSizeHint?: string;
  /** True while any chosen photo is still uploading: a form's Save must not run then (the photo would be left out). */
  onBusyChange?: (busy: boolean) => void;
  /** How many chosen photos failed to upload and are still on screen (a form asks before saving without them). */
  onFailedChange?: (failed: number) => void;
  /** The photo area does nothing while a save runs: a photo added or removed then would not be in what is saved. */
  disabled?: boolean;
}

/** One chosen photo that is not stored yet (or failed): shown at once, with its state. */
interface PendingPhoto {
  id: string;
  file: File;
  preview: string | null;
  status: 'waiting' | 'uploading' | 'failed';
  reason?: string;
}

type ImageUploadT = ReturnType<typeof useT>;

/** Name every file refused before upload, one clause per reason (type / size). */
function describeRefused(t: ImageUploadT, refused: readonly RefusedFile[]): string | null {
  if (refused.length === 0) return null;
  const names = (reason: RefusedFile['reason']) =>
    refused
      .filter(r => r.reason === reason)
      .map(r => r.name)
      .join('، ');
  const parts: string[] = [];
  if (refused.some(r => r.reason === 'type')) {
    parts.push(t('errors.refusedType', { files: names('type') }));
  }
  if (refused.some(r => r.reason === 'size')) {
    parts.push(t('errors.refusedSize', { files: names('size') }));
  }
  return parts.join(' · ');
}

export function ImageUpload({
  value,
  onUpload,
  onRemove,
  confirmRemove,
  folder = 'products',
  storeId,
  label,
  accept = IMAGE_UPLOAD_ACCEPT,
  className = '',
  aspectRatio = 'free',
  recommendedSizeHint,
  onBusyChange,
}: ImageUploadProps) {
  // Map aspect ratio to a Tailwind class. Used on the empty dropzone so
  // the merchant sees the same rectangle the storefront will render in.
  // Every non-'free' ratio gets a max-width cap — without one, the box
  // spans the full form column and creates a giant empty square (e.g.
  // the category-form 1/1 box collapsed to a ~600px-tall square with a
  // 96px-tall thumbnail floating inside, reported 2026-05-17).
  const aspectClass =
    aspectRatio === '3/2'
      ? 'aspect-[3/2] max-w-sm'
      : aspectRatio === '3/4'
        ? 'aspect-[3/4] max-w-xs'
        : aspectRatio === '1/1'
          ? 'aspect-square max-w-xs'
          : '';
  const t = useT('components.imageUpload');
  const locale = useLocale();
  const resolvedLabel = label ?? t('label');
  const { uploading, progress, error, setError, uploadSingle } = useImageUpload();
  const [localError, setLocalError] = useState<string | null>(null);
  useEffect(() => {
    onBusyChange?.(uploading);
    return () => onBusyChange?.(false);
  }, [uploading, onBusyChange]);

  const handleFiles = useCallback(
    async (fileList: FileList) => {
      const file = fileList[0];
      if (!file) return;

      const acceptTypes = accept.split(',').map(a => a.trim());
      const typeOk = acceptTypes.some(
        tp => file.type === tp || (tp.endsWith('/*') && file.type.startsWith(tp.replace('/*', '/')))
      );
      // The caller's `accept` may only narrow the server's list, never widen it.
      const { refused } = partitionImageFiles([file]);
      if (!typeOk && refused.length === 0) {
        refused.push({ name: file.name, reason: 'type' });
      }
      if (refused.length > 0) {
        setLocalError(describeRefused(t, refused));
        return;
      }

      setLocalError(null);
      setError(null);
      // Map our '3/2' / '3/4' / '1/1' prop values to '3:2' / '3:4' / '1:1'
      // for the API (the resize service's ASPECT_TARGETS keys use ':' notation).
      const aspectQuery =
        aspectRatio === '3/2'
          ? '3:2'
          : aspectRatio === '3/4'
            ? '3:4'
            : aspectRatio === '1/1'
              ? '1:1'
              : undefined;
      const url = await uploadSingle(file, folder, storeId, aspectQuery);
      if (url) onUpload(url);
    },
    [accept, aspectRatio, folder, onUpload, setError, storeId, t, uploadSingle]
  );

  // Wrap the caller's onRemove so we ALSO delete the R2 object server-side
  // (per ahmad's 2026-05-16 ask: 'r2 must be bidirectional — if i delete
  // from admin it's deleted from storage'). The delete fires before the
  // local state clears so it happens against the still-current URL.
  // fire-and-forget — caller's onRemove runs regardless of network state.
  const handleRemoveWithR2 = useCallback(async () => {
    if (confirmRemove && !(await confirmRemove())) return;
    void deleteR2Object(value);
    onRemove?.();
  }, [value, onRemove, confirmRemove]);

  if (value) {
    // Preview path: skip the aspect wrapper — the inner thumbnail is a
    // fixed 96px-tall image, so wrapping it in an aspect-square or
    // aspect-[3/2] box paints a giant empty rectangle around a tiny
    // image. The wrapper only makes sense on the empty dropzone where
    // the dashed-border frame benefits from the shape preview.
    return (
      <div className={className}>
        <UploadPreview value={value} alt={resolvedLabel} onRemove={handleRemoveWithR2} />
        {recommendedSizeHint && (
          <p className="mt-2 text-xs text-muted-foreground">
            {localizeSizeHint(recommendedSizeHint, locale)}
          </p>
        )}
      </div>
    );
  }

  const displayError = localError ?? error;

  return (
    <div className={className}>
      <div className={aspectClass}>
        <UploadDropzone accept={accept} onFiles={handleFiles} paddingClass="p-6">
          {uploading ? (
            <UploadProgress
              progress={progress}
              label={t('uploadingPercent', { progress })}
              trackWidthClass="w-32"
            />
          ) : (
            <>
              <svg
                className="mx-auto h-10 w-10 text-muted-foreground"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={1.5}
                  d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
                />
              </svg>
              <p className="mt-1 text-sm text-muted-foreground">{resolvedLabel}</p>
              <p className="text-xs text-muted-foreground">{t('browse')}</p>
            </>
          )}
        </UploadDropzone>
      </div>
      {recommendedSizeHint && (
        <p className="mt-2 text-xs text-muted-foreground">
          {localizeSizeHint(recommendedSizeHint, locale)}
        </p>
      )}

      {displayError && <p className="mt-1 text-xs text-destructive-ink">{displayError}</p>}
    </div>
  );
}

export function MultiImageUpload({
  values,
  onChange,
  folder = 'products',
  storeId,
  label,
  max = 10,
  className = '',
  recommendedSizeHint,
  onBusyChange,
  onFailedChange,
  disabled = false,
}: MultiImageUploadProps) {
  const t = useT('components.imageUpload');
  const locale = useLocale();
  const resolvedLabel = label ?? t('multiLabel');
  const { uploading, progress, error, setError, uploadMulti } = useImageUpload();
  const [localError, setLocalError] = useState<string | null>(null);
  // The attach after an upload must see the values as they are THEN: the merchant can remove,
  // reorder or add images while a batch is in flight, and the closure's copy would undo that.
  const valuesRef = useRef(values);
  useEffect(() => {
    valuesRef.current = values;
  }, [values]);
  // Every chosen photo is a tile from the moment it is chosen; the queue sends one at a time, so a failed photo costs only itself.
  const [pending, setPending] = useState<PendingPhoto[]>([]);
  const queue = useRef<PendingPhoto[]>([]);
  const running = useRef(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const busy = pending.some(p => p.status !== 'failed');
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  const failedCount = pending.filter(p => p.status === 'failed').length;
  useEffect(() => {
    onFailedChange?.(failedCount);
  }, [failedCount, onFailedChange]);
  useEffect(() => () => onFailedChange?.(0), [onFailedChange]);
  // While a save runs nothing here may change (keyboard included): the saved list would not match what is on screen.
  const areaRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    areaRef.current?.toggleAttribute('inert', disabled);
  }, [disabled]);

  const setStatus = useCallback((id: string, patch: Partial<PendingPhoto>) => {
    setPending(prev => prev.map(p => (p.id === id ? { ...p, ...patch } : p)));
  }, []);
  const dropPending = useCallback((id: string) => {
    setPending(prev => {
      const gone = prev.find(p => p.id === id);
      if (gone?.preview) URL.revokeObjectURL?.(gone.preview);
      return prev.filter(p => p.id !== id);
    });
  }, []);
  const drain = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    try {
      for (let item = queue.current.shift(); item; item = queue.current.shift()) {
        setStatus(item.id, { status: 'uploading', reason: undefined });
        const { urls, failed } = await uploadMulti([item.file], folder, storeId);
        if (urls.length > 0) {
          // the values as they are NOW, never the copy from when the photo was chosen
          onChangeRef.current([...valuesRef.current, ...urls]);
          valuesRef.current = [...valuesRef.current, ...urls];
          dropPending(item.id);
        } else {
          setStatus(item.id, { status: 'failed', reason: failed[0]?.reason });
        }
      }
    } finally {
      running.current = false;
    }
  }, [dropPending, folder, setStatus, storeId, uploadMulti]);
  const retry = useCallback(
    (p: PendingPhoto) => {
      setStatus(p.id, { status: 'waiting', reason: undefined });
      queue.current.push(p);
      void drain();
    },
    [drain, setStatus]
  );

  const handleFiles = useCallback(
    async (fileList: FileList) => {
      const remaining = max - values.length - pending.length;
      if (remaining <= 0) {
        setLocalError(t('errors.maxReached', { max }));
        return;
      }

      // Refuse (and name) what the server would refuse before anything is sent (FU46 I-1a).
      const { accepted, refused } = partitionImageFiles(Array.from(fileList));
      const files = accepted.slice(0, remaining);
      const refusedText = describeRefused(t, refused);
      if (files.length === 0) {
        setLocalError(refusedText ?? t('errors.noValidFiles'));
        return;
      }

      setLocalError(refusedText);
      setError(null);
      const added: PendingPhoto[] = files.map((file, i) => ({
        id: `p${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
        file,
        preview: typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null,
        status: 'waiting',
      }));
      setPending(prev => [...prev, ...added]);
      queue.current.push(...added);
      void drain();
    },
    [drain, max, pending.length, setError, t, values]
  );

  const removeImage = useCallback(
    (index: number) => {
      // Bidirectional delete — same posture as ImageUpload.handleRemoveWithR2.
      // Fires R2 delete before local state clear; local always wins on UI.
      void deleteR2Object(values[index]);
      onChange(values.filter((_, i) => i !== index));
    },
    [onChange, values]
  );

  const moveImage = useCallback(
    (from: number, to: number) => {
      if (to < 0 || to >= values.length) return;
      const next = [...values];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      onChange(next);
    },
    [onChange, values]
  );

  // Both can be true at once: files refused before upload AND files a batch could not store.
  const displayError = [localError, error].filter(Boolean).join(' · ') || null;

  return (
    <div className={className} ref={areaRef} aria-busy={disabled || undefined}>
      <MultiImageGrid values={values} onMove={moveImage} onRemove={removeImage} />
      {pending.length > 0 && (
        <ul className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
          {pending.map(p => (
            <li
              key={p.id}
              data-testid="pending-photo"
              className="relative aspect-square overflow-hidden rounded-lg border bg-muted"
            >
              {p.preview && (
                <img src={p.preview} alt="" className="h-full w-full object-cover opacity-60" />
              )}
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-2 text-center">
                {p.status === 'failed' ? (
                  <>
                    <p className="text-sm text-destructive-ink">
                      {p.reason ?? t('errors.uploadFailed')}
                    </p>
                    <div className="flex gap-1">
                      <Button type="button" size="sm" onClick={() => retry(p)}>
                        {t('retry')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => dropPending(p.id)}
                      >
                        {t('dismiss')}
                      </Button>
                    </div>
                  </>
                ) : p.status === 'uploading' ? (
                  <UploadProgress
                    progress={progress}
                    label={t('uploadingMulti', { progress })}
                    trackWidthClass="w-24"
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">{t('waiting')}</p>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {values.length < max && (
        <UploadDropzone
          accept={IMAGE_UPLOAD_ACCEPT}
          multiple
          onFiles={handleFiles}
          paddingClass="p-8"
        >
          {uploading ? (
            <UploadProgress
              progress={progress}
              label={t('uploadingMulti', { progress })}
              trackWidthClass="w-40"
            />
          ) : (
            <>
              <svg
                className="mx-auto h-12 w-12 text-muted-foreground"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={1.5}
                  d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
                />
              </svg>
              <p className="mt-2 text-sm text-muted-foreground">{resolvedLabel}</p>
              <p className="text-xs text-muted-foreground">
                {t('browseMulti', { count: values.length, max })}
              </p>
            </>
          )}
        </UploadDropzone>
      )}

      {recommendedSizeHint && (
        <p className="mt-2 text-xs text-muted-foreground">
          {localizeSizeHint(recommendedSizeHint, locale)}
        </p>
      )}
      {displayError && <p className="mt-1 text-xs text-destructive-ink">{displayError}</p>}
    </div>
  );
}
