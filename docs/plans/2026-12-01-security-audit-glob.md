# Security Audit: glob GHSA-qxr8-q827-836c (2026-12-01)

Goal: the merge queue's "Security Audit" job (`node .github/scripts/audit-gate.mjs`, production deps, any severity) failed on
GHSA-qxr8-q827-836c (glob, moderate, `ignore` patterns lack the braceExpandMax limit), published 2026-12-01T01:39Z.

- Affected: glob >= 13.0.5, <= 14.0.5. Patched: 14.0.6 (14.0.7 is current). glob 7.2.3 (archiver-utils, fstream, zip-stream, rimraf) is outside the range.
- Only affected copy: hoisted `node_modules/glob` 14.0.3, forced by our `overrides` (`glob@9.3.5`, `glob@^12.0.0`, `glob@^13.0.6`, `glob@11.1.0`, `glob@^10.3.7` -> `^14.0.3`). Consumers: @sentry/bundler-plugin-core, @sentry/bundler-plugins, swagger-jsdoc, gaxios/rimraf (prod-classified in the lockfile), @node-minify/core, @opennextjs/cloudflare, rimraf (dev). All are build/tooling use with repo-controlled patterns; no consumer passes untrusted `ignore` patterns, and none is in a Worker bundle.
- Fix (smallest, same major): the five override targets move `^14.0.3` -> `^14.0.6`; lockfile regenerated with `npm update glob --package-lock-only`. Result: glob 14.0.7 (+ its minimatch range `^11.0.5`).
- Not done: no allow-list entry, no threshold change, no job change.
- Proof: `node .github/scripts/audit-gate.mjs` exits 1 on main's lockfile and 0 here.
