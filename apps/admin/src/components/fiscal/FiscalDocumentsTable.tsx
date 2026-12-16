'use client';

import { buttonVariants } from '@/components/ui/Button';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { Badge } from '@ebda/ui';
import { useT } from '@/i18n/useT';
import { DataTable, type DataTableColumn } from '../mobile/DataTable';
import {
  formatFiscalDate,
  formatFiscalMoney,
  type FiscalDocument,
} from '../../lib/fiscal-documents';

interface FiscalDocumentsTableProps {
  documents: FiscalDocument[];
  timeZone?: string | null;
  /** Link to the order the document belongs to; null/undefined hides the link. */
  orderHref?: (doc: FiscalDocument) => string | null;
  /** Where "Open" goes (the HTML viewer page). */
  openHref: (doc: FiscalDocument) => string;
  emptyState?: ReactNode;
  /** Archive view: adds customer, payment, ETA and currency columns. */
  extended?: boolean;
}

/** One table for the merchant Invoices page and the super-admin archive. */
export function FiscalDocumentsTable({
  documents,
  timeZone,
  orderHref,
  openHref,
  emptyState,
  extended = false,
}: FiscalDocumentsTableProps) {
  const t = useT('invoices');
  const locale = useLocale();
  const moneyDir = locale === 'ar' ? 'rtl' : 'ltr';

  const columns: DataTableColumn<FiscalDocument>[] = [
    {
      header: t('columns.number'),
      primaryOnMobile: true,
      cell: d => (
        <span dir="ltr" className="font-mono text-sm font-medium text-foreground">
          {d.number}
        </span>
      ),
    },
    {
      header: t('columns.type'),
      cell: d => (
        <div>
          <span>{t(`types.${d.docType}`)}</span>
          {d.originalNumber && (
            <p className="text-xs text-muted-foreground">
              {t('againstInvoice')}{' '}
              <span dir="ltr" className="font-mono">
                {d.originalNumber}
              </span>
            </p>
          )}
        </div>
      ),
    },
    {
      header: t('columns.status'),
      mobileBadge: true,
      cell: d => (
        <Badge variant={d.status === 'cancelled' ? 'destructive' : 'success'}>
          {t(`statuses.${d.status}`)}
        </Badge>
      ),
    },
    {
      header: t('columns.issuedAt'),
      hideOnMobile: true,
      cell: d => (
        <span className="text-muted-foreground">
          {formatFiscalDate(d.issuedAt, locale, timeZone)}
        </span>
      ),
    },
    {
      header: t('columns.order'),
      hideOnMobile: true,
      cell: d => {
        const href = orderHref?.(d) ?? null;
        if (!d.orderNumber) return <span className="text-muted-foreground">—</span>;
        return href ? (
          <Link href={href} className="font-mono text-primary hover:underline" dir="ltr">
            {d.orderNumber}
          </Link>
        ) : (
          <span dir="ltr" className="font-mono">
            {d.orderNumber}
          </span>
        );
      },
    },
    {
      header: t('columns.net'),
      hideOnMobile: true,
      cell: d => <span dir={moneyDir}>{formatFiscalMoney(d.netAmount, d.currency, locale)}</span>,
    },
    {
      header: t('columns.vat'),
      hideOnMobile: true,
      cell: d => <span dir={moneyDir}>{formatFiscalMoney(d.vatAmount, d.currency, locale)}</span>,
    },
    {
      header: t('columns.total'),
      cell: d => (
        <span dir={moneyDir} className="font-semibold text-foreground">
          {formatFiscalMoney(d.totalAmount, d.currency, locale)}
        </span>
      ),
    },
    ...(extended ? extendedColumns(t) : []),
    {
      header: t('columns.actions'),
      cell: d => (
        <Link href={openHref(d)} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
          {t('open')}
        </Link>
      ),
    },
  ];

  return (
    <DataTable<FiscalDocument>
      ariaLabel={t('title')}
      columns={columns}
      rows={documents}
      rowKey={d => d.id}
      emptyState={emptyState}
    />
  );
}

type Translate = ReturnType<typeof useT>;

/** A translated enum value, or the raw value when the API sends one the admin has no label for yet. */
function label(t: Translate, group: string, value: string): string {
  const key = `${group}.${value}`;
  return t.has(key) ? t(key) : value;
}

function extendedColumns(t: Translate): DataTableColumn<FiscalDocument>[] {
  return [
    {
      header: t('columns.customer'),
      hideOnMobile: true,
      cell: d => (
        <div>
          <span>{d.customerName ?? '—'}</span>
          {d.contactMasked && (
            <p dir="ltr" className="text-sm text-muted-foreground">
              {d.contactMasked}
            </p>
          )}
        </div>
      ),
    },
    {
      header: t('columns.payment'),
      hideOnMobile: true,
      cell: d => (
        <div>
          <span>{d.paymentMethod ? label(t, 'paymentMethods', d.paymentMethod) : '—'}</span>
          {d.paymentStatus && (
            <p className="text-sm text-muted-foreground">
              {label(t, 'paymentStatuses', d.paymentStatus)}
            </p>
          )}
        </div>
      ),
    },
    {
      header: t('columns.eta'),
      hideOnMobile: true,
      cell: d =>
        d.etaStatus ? (
          <div>
            <Badge variant={d.etaStatus === 'accepted' ? 'success' : 'secondary'}>
              {label(t, 'etaStatuses', d.etaStatus)}
            </Badge>
            {d.etaUuid && (
              <p dir="ltr" className="font-mono text-sm text-muted-foreground" title={d.etaUuid}>
                {d.etaUuid.slice(0, 8)}…
              </p>
            )}
          </div>
        ) : (
          <span className="text-muted-foreground">
            {d.etaKnown === false ? t('etaUnknown') : t('etaNone')}
          </span>
        ),
    },
    {
      header: t('columns.currency'),
      hideOnMobile: true,
      cell: d => <span dir="ltr">{d.currency}</span>,
    },
  ];
}
