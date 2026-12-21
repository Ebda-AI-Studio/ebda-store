# Localized product photo guidance and order email sizes

- Put the full create/edit photo hint in the Arabic and English catalogs.
- Share the shopper order page's legacy size fallback with bilingual order confirmation emails, after `orderLineVariantTitle`.
- Preserve merchant snapshots, mixed-direction escaping, prices and upload behavior. This follows #1601; no change to that PR.
- Verify both photo messages and rendered order emails in GitHub CI; no local tests or builds.
