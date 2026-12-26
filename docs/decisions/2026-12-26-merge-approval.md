# Merge approval: the ebda-store queue on 2026-12-26

Ahmad approved merging the open pull requests in `Ebda-AI-Studio/ebda-store` on 2026-12-26, and asked to approve each head himself. His words, verbatim, from his own phone (+201207761882):

- 13:37:39 EET, message `phonemsg-01MAS28SDPPHVEQSG4PNX9KDHC`: "Check them merge the rest and the bumps as well"
- 13:39:00 EET, message `phonemsg-01MAS2B8D1BAFGWA9247E6DSBC`: "You review the chnage and tell me and i will approve manually tell me which to approve the diff"

The second message decides how the first is read: he approves manually, head by head, after the review. The heads are named below; his own `Approval-Entry` comment on a PR, pinned to that PR's head, is the act that approves that head. Nothing in this record approves a head on his behalf, and no line here substitutes for his comment.

Approval-Entry DEC-MERGE-APPROVAL-1226 — this entry covers these four merges, at these heads, and nothing else:

- #1892 `b596935f9` — the records archive.
- #1893 `0692bec13` — the safe half of #1837.
- #1894 `79b3feda8` — the purge on proof of the account id, rebuilt on the archive branch. It is stacked on #1892's branch, so it is rebased onto main after #1892 lands; the rebased head is a different head and needs its own line here.
- #1895 `a741e96f0` — the trufflehog action bump.

What this entry does not do:

- It does not cover #1896. That is the npm-minor-patch bump: it touches no money or auth path, so the gate asks it for no approval line, and its head still moves while the lockfile is repaired. It merges on its checks alone, or it does not merge.
- It does not name #1837. That PR stays held; it is a draft with the `hold` label and nobody merges it under this entry.
- It does not approve a different head. Any push that moves a head needs a fresh `Approval-Entry` citing this record and naming the new head: the merge gate re-checks the head it is given, and a stale pin would approve code he never saw.
- It does not waive the AI review. The check is red at the credential, the gate refuses every PR while it is, and this entry cannot make it green.
- It does not approve a PR opened after this record, nor a different order of merging. The order is #1892, then #1894 rebased, then #1893, then the bumps, two at most in the queue at a time.

Evidence: his messages are replies to the queue he asked about, the first names merging as the instruction and "the rest and the bumps as well" as the scope, the second makes his own per-head approval the act, and the four heads above are the heads their pull requests carry as this record is written (2026-12-26, 15:01 EET) and none of them has moved since he spoke. Cost if wrong: a merge lands that he did not approve, which is why this names heads, exclusions and the approval act rather than "everything".
