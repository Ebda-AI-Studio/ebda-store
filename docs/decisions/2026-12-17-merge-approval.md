# Merge approval: the ebda-store queue on 2026-12-17

Ahmad approved merging the open pull requests in `Ebda-AI-Studio/ebda-store` on 2026-12-17, after resuming the queue that evening. His words, verbatim, from his own phone (+201207761882) at 21:54:02 EET, message `phonemsg-01MA2S37XNYM30A0JGK9XZ1JN7`:

> I aprrove all the merges check with main before merging as well

Approval-Entry DEC-MERGE-APPROVAL-1217 — this entry covers the merges he asked for, in the review order he set, and nothing else. The heads as they stood when this record was written: #1367 `660682005`, #1517 `e9ed0c6e0`, #1533 `00c9b7bb7`, #1545 `3f66496f1`, #1547 `72dff6fa7`, #1548 `35aaa80d5`, #1549 `01f2d76c6`, #1550 `9e190627b`, #1551 `d2d6a0c4b`. #1448 was already merged (`30580471d`) under the same instruction.

What this entry does not do:

- It does not name #904. That PR is held: whether it is already superseded by main's own InstaPay dedupe behaviour is a question he has not answered, so it is not a merge this entry covers.
- It does not choose between #1549 and #1550. They are alternatives; #1550 replaces #1549, so at most one of them lands.
- It does not waive the two before/after reviews. #1367 (refund hold), #1517 (the release-2 rollout precondition) and #1533 (what the InstaPay reader logs) each still need his word on the change itself before their head goes in.
- It does not approve a different head. Any push that moves a head needs a fresh `Approval-Entry` citing this record and naming the new head: the merge gate re-checks the head it is given, and a stale pin would approve code he never saw.

Evidence: his message is a reply to the queue he had just resumed, it names merging as the instruction and "check with main before merging" as the condition, and every head above carried a green check suite when this record was written. Cost if wrong: a merge lands that he did not approve, which is why this names heads and exclusions rather than "everything".
