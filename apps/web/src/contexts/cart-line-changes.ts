/**
 * Cart writes the server has not answered yet: line changes (quantity, removal), adds and bundle removals.
 *
 * An answer carries the WHOLE cart, so an older one must not replace a newer one:
 *   - the changes of one line are sent one at a time, so the server handles them in tap order (the order is placed from
 *     the server's cart, not from the screen); a tap that a later one overtakes before it is sent is never sent;
 *   - while a change waits, its number stays on top of whatever cart arrives;
 *   - when writes of different kinds or different lines ran together, their answers may cross: each is trusted for what
 *     it changed only, and the cart is read again once the last one is back. (Adds among themselves: cart-pending.ts.)
 */
export const SKIPPED = Symbol('skipped');

interface WriteDone {
  /** Answers may have crossed: trust this one for its own change only. */
  crossed: boolean;
  /** No write is waiting any more. */
  allDone: boolean;
}

export function createLineChanges() {
  const wanted = new Map<string, { quantity: number; open: number }>();
  const queues = new Map<string, Promise<unknown>>();
  const latest = new Map<string, number>();
  const others = { add: 0, bundle: 0 };
  let taps = 0;
  let crossed = false;
  const noop = () => {};

  const state = (): WriteDone => {
    const out = { crossed, allDone: wanted.size === 0 && others.add === 0 && others.bundle === 0 };
    if (out.allDone) crossed = false;
    return out;
  };

  return {
    /** A tap on a line: `quantity` 0 is a removal. Returns the tap's number. */
    start(id: string, quantity: number): number {
      if (others.add > 0 || others.bundle > 0 || [...wanted.keys()].some(other => other !== id))
        crossed = true;
      wanted.set(id, { quantity, open: (wanted.get(id)?.open ?? 0) + 1 });
      latest.set(id, ++taps);
      return taps;
    },

    /** Send after the line's earlier changes have their answers (at once when there are none), unless overtaken. */
    inTurn<T>(id: string, tap: number, send: () => Promise<T>): Promise<T | typeof SKIPPED> {
      const job = (): Promise<T | typeof SKIPPED> =>
        latest.get(id) === tap ? send() : Promise.resolve(SKIPPED);
      const before = queues.get(id);
      const run = before ? before.then(job) : job();
      const tail: Promise<unknown> = run.then(noop, noop).then(() => {
        if (queues.get(id) === tail) queues.delete(id);
      });
      queues.set(id, tail);
      return run;
    },

    /** One change of the line has its answer (or was skipped). */
    end(id: string): WriteDone & { lineWaits: boolean } {
      const change = wanted.get(id);
      if (change && --change.open <= 0) wanted.delete(id);
      return { lineWaits: wanted.has(id), ...state() };
    },

    /** An add or a bundle removal starts. */
    begin(kind: 'add' | 'bundle') {
      // several adds are cart-pending.ts's business; anything else beside this one may cross it
      if (wanted.size > 0 || others.bundle > 0 || (kind === 'bundle' && others.add > 0))
        crossed = true;
      others[kind] += 1;
    },

    /** An add or a bundle removal has its answer. */
    done(kind: 'add' | 'bundle'): WriteDone {
      others[kind] -= 1;
      return state();
    },

    /** The cart to show: `list` with the numbers still on their way. */
    over<L extends { id: string; quantity: number }>(list: L[]): L[] {
      if (wanted.size === 0) return list;
      return list.flatMap(line => {
        const change = wanted.get(line.id);
        if (!change) return [line];
        return change.quantity <= 0 ? [] : [{ ...line, quantity: change.quantity }];
      });
    },

    /** The cart is being emptied: nothing not yet sent is sent. */
    clear() {
      wanted.clear();
      latest.clear();
      crossed = false;
    },
  };
}
