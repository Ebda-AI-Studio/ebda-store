// Corners against the foundation (tokens.ts): control 12 (rounded-md), surface 14 (rounded-lg) or pill (rounded-full). Control heights have
// their own guard (tests/unit/design-target-size-ratchet.test.ts). Source scan only: it reads class names, not rendered pixels.
// NOT covered: apps/web is measured by class name only (its --radius is 0.75rem, so there rounded-lg draws 12px and rounded-md 10px);
// single-corner CSS properties (border-start-start-radius); borderRadius in inline styles; a bare `rounded` alone on a line of a
// multi-line className.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const APPS = ['admin', 'web', 'orders', 'accounts', 'status'];

const ON_SCALE = /^(?:md|lg|full|none|\[var\(.*\)\]|\[inherit\])$/;
const ROUNDED = /(?<![\w-])rounded(?:-(?:ss|se|es|ee|tl|tr|bl|br|t|b|l|r|s|e)(?![a-z]))?(?:-(\[[^\]]*\]|[a-z0-9]+))?(?![\w-])/g;
/** [{ rule, line, text }] for one source file */
export function scaleIssues(src) {
  const out = [];
  const lineOf = (i) => src.slice(0, i).split('\n').length;
  src.split('\n').forEach((line, i) => {
    if (/^\s*(?:\/\/|\*|\/\*|import\b)/.test(line)) return;
    for (const m of line.matchAll(ROUNDED)) {
      // the bare word is a class only inside a string
      if (!m[0].includes('-') && !/["'`]/.test(line)) continue;
      const value = m[1] ?? '';
      if (!ON_SCALE.test(value)) out.push({ rule: 'radius', line: i + 1, text: m[0] });
    }
  });
  return out;
}

/** apps whose pages are written as CSS (files or strings in .ts): only corners can be told apart there, not which rule is a control */
export const CSS_APPS = ['marketing', 'company', 'accounts', 'status', 'api'];

const ON_CSS_SCALE = /^(?:0|0px|12px|14px|999px|9999px|50%|100%|inherit|var\(.*\))$/;

export function cssRadiusIssues(src) {
  const out = [];
  src.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(/border-radius:\s*([^;}"'`]+)/g)) {
      const value = m[1].replace(/!important/, '').trim();
      // every corner of a shorthand has to be on the scale, each matched in full (`0.5rem` is not `0`, `12px 8px` is not `12px`)
      if (value.split(/\s+(?![^()]*\))|\s*\/\s*(?![^()]*\))/).every((part) => ON_CSS_SCALE.test(part))) continue;
      out.push({ rule: 'css-radius', line: i + 1, text: `border-radius: ${value}` });
    }
  });
  return out;
}

const walk = (dir, wanted) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name), wanted) : wanted.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  );

/** every issue of the scanned apps, with the repo-relative file */
export function scanRepo(root) {
  const scan = (apps, wanted, find) =>
    apps.flatMap((app) =>
      walk(join(root, 'apps', app, 'src'), wanted).flatMap((path) =>
        find(readFileSync(path, 'utf8')).map((issue) => ({ ...issue, file: path.slice(root.length + 1) })),
      ),
    );
  return [...scan(APPS, /\.tsx$/, scaleIssues), ...scan(CSS_APPS, /\.(css|ts)$/, cssRadiusIssues)];
}

/** { "<rule> <file>": count }, sorted: the starting line that may only shrink */
export function countByFile(issues) {
  const count = {};
  for (const i of issues) count[`${i.rule} ${i.file}`] = (count[`${i.rule} ${i.file}`] ?? 0) + 1;
  return Object.fromEntries(Object.entries(count).sort(([a], [b]) => a.localeCompare(b)));
}
