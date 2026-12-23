/**
 * The shopper's own checkout note and the store's internal order notes are two fields: `customerNotes` is what the shopper typed
 * and is shown back to them; `notes` (delivery line, system lines, staff text) is never shown to them beyond its delivery line.
 *
 * The checkout sends the typed text alone in `customerNotes` AND, as it always did, inside `notes` (the retry fingerprint reads
 * that one, so it must not change). This takes the text out of `notes` when it is exactly the whole of it, or its last part after a
 * line break. Anything else is left whole: text that cannot be told apart is never guessed at. A page from before this field sends
 * no `customerNotes`, and its note stays in `notes` as before.
 */
export function splitShopperNote(sent: { notes?: string; customerNotes?: string }): {
  notes: string | undefined;
  customerNotes: string | undefined;
} {
  const { notes, customerNotes } = sent;
  if (!customerNotes?.trim()) return { notes, customerNotes: undefined };
  if (notes === customerNotes) return { notes: undefined, customerNotes };
  const tail = `\n${customerNotes}`;
  return { notes: notes?.endsWith(tail) ? notes.slice(0, -tail.length) : notes, customerNotes };
}
