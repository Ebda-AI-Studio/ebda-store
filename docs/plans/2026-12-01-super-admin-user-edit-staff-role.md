# Super-admin user edit keeps the role it was not asked to change (2026-12-01)

Must work: a super admin edits any field of a staff user and the user stays staff. Flows: admin `/users/[id]` save (name, status, role); `PUT /api/v1/admin/users/:id`. Must NOT change: #1221 step-up (`requireRecentLogin`) on the route, the role-change audit row with from/to, session revocation on a real role change, the OPERATOR_ONLY and MANAGED_BY_IDENTITY refusals. Done: RED on main, GREEN on the fix (workerd + admin component test), sweep listed in the PR.

## Role model

`users.role` (enum `UserRole`: customer, store_admin, super_admin, staff) is the account's role; a staff user is a platform-namespace account (`store_id` NULL) plus `store_staff` membership rows per store. `staff` is granted by a store invitation (`StaffInvite`, role fixed `staff`), never by the super-admin edit endpoint. So the form SHOWS staff (option present only for a staff user) but the server refuses to grant it.

## Root cause

- UI: `apps/admin/src/app/users/[id]/page.tsx` had no staff option and always sent `role: editRole`; a `<select>` whose value matches no option shows the first one.
- Server (main, `apps/api/src/routes/admin.routes.ts`): the zod enum at :1452 had no `staff`, so a staff user's loaded role could not even be echoed (400); the stale form value `role: 'customer'` for a staff user hits the identity-managed guard at :1579-1583 (`identityManaged && data.role === 'customer'`) and answers 409 MANAGED_BY_IDENTITY. Measured effect on main: the select shows Customer and EVERY save of a staff user is refused (400/409), not a silent demotion. Main also applied any present `role` without comparing to the stored one (:1691 write, `changedFields` listed an unchanged `role`), so a stored role the select does not show would be overwritten on the Postgres path if the guard did not fire first: the guard is the only thing that prevented the demotion, which is why the server now compares and refuses explicitly.

## Change

1. Server: absent or equal `role` = no change (dropped before any write/audit/revocation); `staff` accepted only as an echo, a grant is 409 `STAFF_ROLE_VIA_INVITE`; any other value 400 (zod).
2. UI: real role shown; unknown role renders "unknown", select disabled; `role` and `status` sent only when changed. AR + EN strings.
3. Tests: workers-test `admin-user-edit-role.test.ts` (accounts stub learns `role-staff-` / `nouser-` ids), admin `page.role.test.tsx`.
