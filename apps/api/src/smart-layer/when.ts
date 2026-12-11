/**
 * Moments in the assistant's change tools: ONE accepted form, and the card shows the Cairo time of exactly the moment that is stored.
 * Accepted: YYYY-MM-DDTHH:MM (seconds optional) on the Cairo clock, or the same with Z or an offset. Everything else is refused with a reason, because `new Date` reads
 * "2027-03-10 23:59" on the clock of the machine it runs on. The result is always UTC, so reading it again (an undo, the confirm) changes nothing.
 */
const HOUR = 3_600_000;
const FORM =
  /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d)(?:\.(\d{1,3}))?)?(?:(Z)|([+-])(\d\d):(\d\d))?$/;
export const WHEN_FORM =
  'Write it as YYYY-MM-DDTHH:MM on the Cairo clock (2027-03-10T23:59), or with Z or an offset at the end. Always give the time: when the merchant named only a day, ask which time.';

/** Made on first use: building it costs startup time of the whole API Worker. */
let clock: Intl.DateTimeFormat | undefined;
const partsOf = (t: number): Record<string, string> => {
  clock ??= new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  return Object.fromEntries(clock.formatToParts(new Date(t)).map(x => [x.type, x.value]));
};
/** What the Cairo clock shows at `t`, as a number that can be compared. */
const cairoWall = (t: number): number => {
  const p = partsOf(t);
  const ms = ((t % 1000) + 1000) % 1000;
  return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!, ms);
};

/** A real calendar day, YYYY-MM-DD (30 February is not one). */
export const isDay = (s: string): boolean => {
  const t = /^\d{4}-\d\d-\d\d$/.test(s) ? Date.parse(`${s}T00:00:00Z`) : NaN;
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
};

export function parseWhen(s: string): { iso: string } | { why: string } {
  const m = FORM.exec(s);
  if (!m) return { why: `"${s}" is not a clear Cairo date and time. ${WHEN_FORM}` };
  const [, y, mo, d, h, mi, sec = '00', ms = '0', zulu, sign, oh, om] = m;
  if (
    !isDay(`${y}-${mo}-${d}`) ||
    +h! > 23 ||
    +mi! > 59 ||
    +sec > 59 ||
    +(oh ?? 0) > 14 ||
    +(om ?? 0) > 59
  )
    return { why: `"${s}" does not exist on the calendar or the Cairo clock. ${WHEN_FORM}` };
  const wall = Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!, +sec, +ms.padEnd(3, '0'));
  if (zulu) return { iso: new Date(wall).toISOString() };
  if (sign) {
    const off = (+oh! * 60 + +om!) * 60_000 * (sign === '-' ? -1 : 1);
    return { iso: new Date(wall - off).toISOString() };
  }
  const at = [3, 2].map(x => wall - x * HOUR).filter(t => cairoWall(t) === wall);
  if (at.length === 1) return { iso: new Date(at[0]!).toISOString() };
  return {
    why: at.length
      ? `"${s}" happens twice: the Cairo clock goes back that night. Ask the merchant which one, then send it with +03:00 (before the clock goes back) or +02:00 (after).`
      : `"${s}" does not exist: the Cairo clock goes forward over that hour. Ask the merchant for another time.`,
  };
}

/** A moment as the merchant reads it: the day AND the time, on the Cairo clock (an end at 00:00 and one at 23:59 are different offers). */
// pq-allow(unused-export): imported by workers-do/assistant-card-shows-every-value.test.ts
export function whenText(v: string): { ar: string; en: string } {
  const at = Date.parse(v);
  const p = partsOf(at);
  const ms = new Date(at).getUTCMilliseconds();
  const sec =
    p.second !== '00' || ms ? `:${p.second}${ms ? `.${String(ms).padStart(3, '0')}` : ''}` : '';
  const t = `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}${sec}`;
  // the hour the clock shows twice: say which of the two it is
  const wall = cairoWall(at);
  const twice =
    cairoWall(at + HOUR) === wall
      ? [' (قبل ما الساعة ترجع)', ' (before the clock goes back)']
      : cairoWall(at - HOUR) === wall
        ? [' (بعد ما الساعة ترجع)', ' (after the clock goes back)']
        : ['', ''];
  return { ar: `${t} بتوقيت القاهرة${twice[0]}`, en: `${t} Cairo time${twice[1]}` };
}
