# Category panel unsaved-changes guard + delete copy

Register FOUND (verifier #25): the unsaved-changes guard of store#1223 does not cover the inline Add Category panel, and the category delete dialog says "This cannot be undone" although an Undo toast follows.

## What must work

- Typing in the Add/Edit Category panel, then clicking a link, command palette, sign-out, language switch, Back, or closing the tab, asks "leave without saving?".
- An untouched panel never prompts; a saved panel releases the guard; the panel Close button asks before dropping typed text.
- Delete dialogs that are followed by an Undo toast (category, product list) say the delete can be undone.

## Approach

- New `useInlineFormGuard(open, value, scopeKey)`: snapshot on open (or when the edited id changes), register with `useUnsavedChangesGuard` only while the value differs; `markClean()` after save.
- Applied to: categories panel, size-charts inline editor, finance accounts create form, product FAQ inline row.
- Copy: `categories.page.deleteConfirm` and `products.list.deleteModal.messageAfter` (ar + en).

## Left alone (reason in the PR body)

Modal forms (customer-groups, promotions, bundles, webhooks, reorder rules) sit over a backdrop that blocks sidebar clicks; tab close there is a follow-up.

## Done means

Unit test for the hook, a page test that fails when the panel is unregistered, a copy test for the two dialogs.
