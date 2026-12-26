# Merge approval: the ebda-store queue on 2026-12-26

Ahmad approved merging the open pull requests in `Ebda-AI-Studio/ebda-store` on 2026-12-26, after the board was counted at six open. His words, verbatim, from his own phone (+201207761882) at 13:37:39 EET, message `phonemsg-01MAS28SDPPHVEQSG4PNX9KDHC`:

> Check them merge the rest and the bumps as well

Approval-Entry DEC-MERGE-APPROVAL-1226 — this entry covers the five merges below, at these heads, and nothing else:

- #1892 `b596935f9` — the records archive, with the purge on proof of the account id.
- #1893 `0692bec13` — the safe half of #1837.
- #1894 `79b3feda8` — the purge rebuilt on the archive branch. It is stacked on #1892's branch, so it is rebased onto main after #1892 lands; the rebased head is a different head and needs its own line here.
- #1895 `a741e96f0` — the trufflehog action bump.
- #1896 `16a25cc7d` — the npm-minor-patch bump. Its head moves while the lockfile is repaired; it is not a money/auth path, so the gate asks it for no approval line.

What this entry does not do:

- It does not name #1837. That PR stays held; it is a draft with the `hold` label and nobody merges it under this entry.
- It does not approve a different head. Any push that moves a head needs a fresh `Approval-Entry` citing this record and naming the new head: the merge gate re-checks the head it is given, and a stale pin would approve code he never saw.
- It does not waive the AI review. The check is red at the credential, the gate refuses every PR while it is, and this entry cannot make it green.
- It does not approve a PR opened after this record, nor a different order of merging. The order is #1892, then #1894 rebased, then #1893, then the two bumps, two at most in the queue at a time.

Evidence: his message is a reply to the queue he asked about, it names merging as the instruction and "the rest and the bumps as well" as the scope, and every head above was the head on the PR when this record was written. Cost if wrong: a merge lands that he did not approve, which is why this names heads and exclusions rather than "everything".
