# Store #1605 CI follow-up

- Keep the 48 px checkbox inside the scrollable order actions toolbar. Leave the existing Playwright corner click unchanged so it still detects clipping and row navigation.
- Treat a dashboard response without a products array as a retryable slice error, not an empty list. Render the real hook and card together in the regression; without the guard the card reads `undefined.length`.
- Verify the affected unit and Builder E2E jobs on the signed PR head. No changes to order search, write paths, or CI workflows.
