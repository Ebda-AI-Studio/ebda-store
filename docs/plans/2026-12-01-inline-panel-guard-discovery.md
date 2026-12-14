# Inline panel guard: discovery, not a hand-kept list

Register row 773. `inline-panels-registered.test.ts` (store#1254) checks parity with a hand-kept list of panels. A new panel nobody remembers to list is never checked.

## What must work

- `inline-panels-discovery.test.ts` scans admin `.tsx` for panels (Modal, fixed overlay, show/open flag) that hold form fields and local form state, and fails when one is not registered with the unsaved-changes guard.
- Two shrink-only allowlists with a reason per entry: EXEMPT (short action dialogs, guarded by parent) and FOUND (real gaps).
- Newly guarded here: plans editor, warehouses modal, users invite, manual refund form.

## Done means

A throwaway unregistered panel turns the test red; removing it, green. Removing a real guard (warehouses) turns it red too.
