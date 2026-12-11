// `hidden: true` in an article's front matter keeps the article out of every published place: navigation, home,
// search index, sitemap, llms.txt, help-manifest.json and the assistant corpus. Its address gives the normal 404.
// The source file stays in the repo (the capability guard still reads it); only the published output skips it.
// Both builders (apps/help/scripts/build.mjs, apps/api/scripts/build-help-corpus.mjs) use this one function.

/** True when the front matter of `raw` (the whole .mdx text) has `hidden: true`. */
export function isHiddenSource(raw) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
  if (!m) return false;
  return m[1].split(/\r?\n/).some(line => /^hidden\s*:\s*(['"]?)true\1\s*$/.test(line));
}

/** True when a loaded article (`{ data }` from site-kit loadContent) is hidden. */
export const isHiddenArticle = a => String(a.data?.hidden).toLowerCase() === 'true';
