# Optional OpenAI reviewer

The default is Claude. This alternative uses the [OpenAI Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create) with [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs) and the pinned [GPT-5.4 mini snapshot](https://developers.openai.com/api/docs/models/gpt-5.4-mini). OpenAI API usage is billed separately from a ChatGPT subscription.

1. Land this change through the existing default-branch workflow review rules. A draft does not invoke either provider. A ready PR is reviewed by the provider already configured on the default branch, not by new PR code. If the current provider is unavailable, use only the existing documented exact-head maintainer review process; do not relax checks or use a label alone.
2. Approve sending Ebda's eligible PR diffs to OpenAI, verify the project data controls and access policy, and create a dedicated restricted API key with Responses write access. Save it in the repository Actions secret `EBDA_OPENAI_REVIEW_API_KEY`, never in a PR or log.
3. Set repository Actions variable `AI_REVIEW_PROVIDER` to `openai` only after the updated workflow is live and the secret exists. Validate against a synthetic non-sensitive PR before relying on it. Set the variable back to `claude` or remove it to roll back; the existing `AI_REVIEW_CREDENTIAL` still controls which Claude credential is used.

Only the trusted review job submits the eligible same-repository diff as data; no fork diffs are sent, no PR code executes, and the provider has no tools. The request sets `store: false`; this is not a claim of zero provider retention. No retries, truncation or provider fallback; missing credentials, transport errors, refusals and incomplete/malformed output block the review. Findings and labels still go through the existing exact-head gate. The 400 KB size policy is unchanged. Do not include secrets or customer data in diffs.

Offline: `node --test .github/ai-review/openai.test.mjs`. The fixtures never contact either provider.
