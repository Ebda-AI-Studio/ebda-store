/**
 * A product code is never cut: SHIRT-…-0001 and -0002 cut with an ellipsis look the same, and a merchant scans the list (a
 * touch screen has no hover). From md up it wraps at its hyphens; on a phone it may break anywhere.
 */
export function SkuText({ text, className = '' }: { text: string; className?: string }) {
  return (
    <span
      className={`block whitespace-normal break-all md:break-words md:[word-break:normal] ${className}`}
    >
      {text}
    </span>
  );
}
