/**
 * Production's `billing_reminders` as it is deployed BEFORE migration 0013 (Ruling BILLING-REMINDERS-REBUILD-1): 0001 as it was applied,
 * with the old kind CHECK. The generated 0001 no longer carries a kind CHECK (the allowed kinds are validated in code), so a test that
 * models production adds the old constraint back to the one table it concerns.
 */
export const OLD_KIND_CHECK = `CHECK ("kind" IN ('d7', 'd3', 'd1', 'd0', 'suspended'))`;

const FK_TAIL = `CONSTRAINT "billing_reminders_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores" ("id") ON DELETE CASCADE ON UPDATE CASCADE\n);`;

/** `0001_init.sql` text with production's old kind CHECK on `billing_reminders` */
export function withProductionKindCheck(init0001: string): string {
  if (!init0001.includes(FK_TAIL))
    throw new Error('billing_reminders table not found in 0001 (the test helper needs updating)');
  return init0001.replace(
    FK_TAIL,
    FK_TAIL.replace('\n);', `,\n  CONSTRAINT "billing_reminders_kind_check" ${OLD_KIND_CHECK}\n);`)
  );
}
