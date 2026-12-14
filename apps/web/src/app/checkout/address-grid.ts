/**
 * Building / Floor / Apartment row of the checkout address form. At 500 px the three columns are about 140 px wide:
 * «الدور (اختياري)» and «الشقة (اختياري)» wrap to two lines while «رقم المبنى» stays on one, so the three inputs started at
 * different heights (verifier finding 2026-12-14). Below the `sm` breakpoint every label reserves two lines
 * (`min-h-10` = 2 x the 20 px `text-sm` line), so the inputs share one top edge however the labels wrap; from `sm` up the
 * labels fit one line and the reserve is dropped. The error line of Building sits below its input and moves nothing.
 */
export const ADDRESS_NUMBERS_GRID =
  'grid grid-cols-3 items-start gap-4 [&_label]:min-h-10 sm:[&_label]:min-h-0';
