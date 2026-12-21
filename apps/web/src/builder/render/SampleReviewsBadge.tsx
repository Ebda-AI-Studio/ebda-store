/**
 * «مثال توضيحي» / "Example" on the review block of a DEMO store (register row 3418): the reviews in the template previews are made up, so the
 * block says so. A real store never shows it (`isDemo` is set at provisioning, never by a merchant). Copy follows the marketing site's
 * preview badge («مثال توضيحي»); pure props so the server and the client render the same.
 */
export function SampleReviewsBadge({ isDemo, isRtl }: { isDemo: boolean; isRtl: boolean }) {
  if (!isDemo) return null;
  return (
    <p
      data-testid="sample-reviews-badge"
      dir={isRtl ? 'rtl' : 'ltr'}
      className="mx-auto mb-3 max-w-7xl px-4 text-xs text-muted-foreground sm:px-6 lg:px-8"
    >
      {isRtl ? 'مثال توضيحي' : 'Example'}
    </p>
  );
}
