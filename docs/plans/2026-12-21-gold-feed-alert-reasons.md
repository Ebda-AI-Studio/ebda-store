# Gold feed outage diagnostics (row 3649)

- Record a bounded reason for each failed feed leg or mirror. Report stable aliases, not provider names, raw errors, URLs, or payloads.
- Pass those reasons into the existing all-down operator alert. Keep cache, time budget, provider order, alert severity, and rate calculation/application unchanged.
- Exercise the real feed adapter from the cron test with mocked provider responses. Assert the alert contains only safe diagnostics and no rates were applied. Run in GitHub CI.
