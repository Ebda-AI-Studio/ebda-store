/**
 * Fired after a successful write to a store resource: "needs attention" refetches so a fixed issue clears its badge at once,
 * and the cached shop is dropped so the next page reads what was just saved.
 */
export const ATTENTION_REFRESH_EVENT = 'ebda:attention-refresh';
