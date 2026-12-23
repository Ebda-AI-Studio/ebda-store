import { formatDeliveryDate } from '@ebda/shared';

/** The day words the checkout writes for a store without delivery dates: [word, days after the order, language]. */
const DAY_WORDS = [
  ['Today', 0, 'en'],
  ['Tomorrow', 1, 'en'],
  ['اليوم', 0, 'ar'],
  ['غدًا', 1, 'ar'],
] as const;

/**
 * The delivery line of an order as it reads on a LATER day. "Tomorrow, Evening (6:00 PM–8:00 PM)" was true when the order was
 * placed; read again next week it points at the wrong day, so the word becomes the date it stood for, in the line's own language.
 * A line that already starts with a date is returned as it is.
 */
export function datedDeliveryLine(line: string, placedAt: string, timeZone: string): string {
  const word = DAY_WORDS.find(([w]) => line.startsWith(`${w}, `));
  if (!word) return line;
  const [text, daysAfter, locale] = word;
  try {
    const placedDay = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(placedAt));
    const day = new Date(`${placedDay}T12:00:00Z`);
    day.setUTCDate(day.getUTCDate() + daysAfter);
    return formatDeliveryDate(day.toISOString().slice(0, 10), locale) + line.slice(text.length);
  } catch {
    // An unreadable date or timezone: the shopper's own words are better than a broken page.
    return line;
  }
}
