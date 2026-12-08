# LIFE-2

> Section: Lifecycle emails and referral attribution (2026-10-22, branch `feat/lifecycle-emails`)

- Ruling LIFE-2 (rewritten 2026-12-08, PR #1382) - the mails that help an owner come from three places, and none of them adds a cron:
  - Setup mails (days 1, 3, 5, 7): ONE sleeping run per store (`lifecycle-emails`), started by `store/went-live` when a closed store opens, whoever opens it, with or without a trial. The days count from the opening. The end of a suspension starts nothing.
  - Trial mail (4 days before the end): the last step of the daily billing run, for every store in its trial, also one that never opened. It left the sleeping run because that run needs an opening.
  - First-order mail: `order/created`, for every store, also one made by a super admin.
  - Each goes once per store (`store_lifecycle_emails`), only to a confirmed address, never after unsubscribing, and never more than a day late. At most 2 a day.
  - Payment reminders are account mail and go on after unsubscribing. During a trial they say what happens at its end for the way to pay that was chosen; without one they ask to choose. A trial that has ended gets no reminder.
- Cost if wrong: an owner gets a mail that does not fit, or misses one; no amount, charge or plan changes. A store that was open before the deploy gets no setup mails. A missed daily run means no trial mail for the trials of that day (the 3-day reminder still comes). A first order placed while the owner's address is not confirmed is recorded as skipped and is not announced later. A test order by anyone but the owner counts as the first order.
- Before: the run was started by `store/self-serve-provisioned`, only for stores with a signup trial, and counted from the creation.
