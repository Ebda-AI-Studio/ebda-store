# Product status filter tap targets (row 894)

- Keep the existing status filter, copy, height, keyboard behavior, and selection styling. Give its shared radio buttons a 44 px minimum width and center the text when the minimum applies.
- Extend the product filter layout regression to pin the shared button dimensions and the product screen's use of that component. Verify against the parent and the draft head without running local suites.
- Leave semantic search unchanged (row 1115): SEARCH-SEMANTIC-LIVE-3 records overlapping cosine scores for wanted and off-topic queries. A stricter absolute threshold alone cannot separate them.
