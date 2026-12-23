import { BRAND, type LookDefinition, type LookTemplate } from '@ebda/shared';

/**
 * The public demo store of a template: `storedemo` for Qamar, `storedemo-<template>` for the others (same labels as DEMO_HOSTS in
 * apps/web/src/lib/demo-hosts.ts). Built, not listed, so no slug is spelled here. The zone is `BRAND.hosts.storeZone` (rule M09).
 */
function demoHost(template: LookTemplate): string {
  return template === 'qamar' ? 'storedemo' : `storedemo-${template}`;
}

/** A demo store wearing this look, in the language the merchant is using. */
export function lookDemoUrl(look: LookDefinition, locale: 'ar' | 'en'): string {
  return `https://${demoHost(look.template)}.${BRAND.hosts.storeZone}/${locale}?look=${look.id}`;
}
