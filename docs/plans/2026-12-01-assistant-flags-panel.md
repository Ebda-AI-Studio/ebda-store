# Assistant platform flags: super-admin panel + server step-up (2026-12-01)

Must work: a super admin reads and edits the platform assistant switches (global stop + mode cap, shadow, product stop, stopped tools) from the admin, not from a browser console; saving needs a fresh sign-in, enforced by the API, not only the UI.
Flows exercised: GET / PUT `/api/v1/admin/assistant/flags` on the built Worker (workerd), the panel through the real api client with the shared step-up host.
Must NOT change: the flags API shape, the per-store mode control, the other admin pages; a store owner still gets 403.
Done = server test RED without `requireRecentLogin` and GREEN with it; UI tests RED on each reverted behaviour (PR body, Mutation check).

## Findings

- The PUT had `authenticate, requireMfaEnrolled, authorize('super_admin')` and NO step-up: a stale or stolen super-admin session could stop the assistant for every merchant. It now runs `requireRecentLogin` (403 STEP_UP_REQUIRED, same contract as the other guarded routes), listed in `tests/unit/step-up-guarded-routes.test.ts`.
- The API has no "per-product MODES": `product` is `{ kill }` only (a stop for the Ebda Store product). The panel edits exactly what the API holds. Per-STORE modes stay on the store dashboard.
- `PUT global` REPLACES the whole object, so the panel always sends stop + mode + shadow together.

## Design

Section "Assistant controls" under Platform settings (`/platform-settings`, already super-admin only). Stop switch, mode cap select (no limit / off / answer only / suggest / act), product stop, shadow, stopped tools (one name per line, validated like the API: 1-64 chars, max 100). Save asks for a confirm (the stop switch is the danger tone), then `apiPut`, which opens the shared step-up dialog on 403 and retries once; a cancelled prompt saves nothing and keeps the edit. ar + en strings under `platformSettings.assistant`; controls are 44px rows / `h-11` fields from the foundation tokens.

## Cost if wrong

A super admin can no longer save from a stale session (they confirm their sign-in once). Nothing else changes for merchants.
