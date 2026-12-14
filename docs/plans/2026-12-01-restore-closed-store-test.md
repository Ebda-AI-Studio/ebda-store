# Restore of a closed store: workerd test and run-time warning

Register rows 808 + 809. store#1233 made the restore replay `do_flags` last, because a closed store's backup holds `do_flags.closed = 1` and the StoreDO answers 423 STORE_CLOSED to every further `__import` once it lands. Only a unit-level check covered it.

## What must work

- A workerd test restores the backup of a closed store through the real driver (`restoreStoreOverHttp`) into the real StoreDO: no 423 mid-replay, data back, store ends closed (a further import is refused with 423). Control: an open store stays open.
- `restore-store-do.mjs` prints a WARNING before writing when the backup is a closed store: it stays closed, do_flags is replayed last, no re-run or `--wipe` on the same StoreDO (use a fresh id), a replay that dies early leaves the target open.

## Done means

Reverting the ordering (`names = order`) makes the test fail with `HTTP 423 STORE_CLOSED` on the first products import.
