/** Register 3519 (d): the store activity log reads in the page's language: every action the API records has a label, details too. */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import en from '../../apps/admin/src/i18n/messages/en.json';
import ar from '../../apps/admin/src/i18n/messages/ar.json';
import { activityDetail } from '../../apps/admin/src/lib/audit-labels';

const ROOT = path.join(__dirname, '../..');
/** `action:` values in audit-writing files that are not audit actions (decision and job outcomes). */
const NOT_AUDIT = new Set(
  'approve refuse migrate noop scrub skipped suspended unblocked canceled charged credited deactivated'.split(
    ' '
  )
);

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap(name => {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) return files(p);
    return p.endsWith('.ts') && !p.includes('.test.') ? [p] : [];
  });

const actions = [
  ...files(path.join(ROOT, 'apps/api/src')),
  ...files(path.join(ROOT, 'packages/repo/src')),
]
  .map(f => readFileSync(f, 'utf8'))
  .filter(s => /auditLog|audit_logs|writeAudit|audit\(/.test(s))
  .flatMap(s => [...s.matchAll(/action:\s*'([A-Za-z0-9_.]+)'/g)].map(m => m[1]))
  .filter(a => !NOT_AUDIT.has(a));

const key = (a: string) =>
  a
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

describe.each([
  ['en', en],
  ['ar', ar],
])('%s audit labels', (_name, messages) => {
  it('cover every action the API records', () => {
    expect(actions.length).toBeGreaterThan(100);
    const labels = messages.audit.actionLabels as Record<string, string>;
    expect([...new Set(actions)].filter(a => !labels[key(a)])).toEqual([]);
  });
});

const lookup = (m: typeof en) => {
  const read = (k: string) =>
    k
      .split('.')
      .reduce<unknown>((o, part) => (o as Record<string, unknown> | undefined)?.[part], m.audit);
  const t = ((k: string) => read(k)) as ((k: string) => string) & { has: (k: string) => boolean };
  t.has = k => read(k) !== undefined;
  return t;
};

/**
 * Every resource type and every detail key of an audit row (an object with `action` and `resourceType`) in the API source.
 * "Shipping carrier config", "Gold rate" and most detail names reached the Arabic log in English.
 */
const written = (() => {
  const types = new Set<string>();
  const keys = new Set<string>();
  const literals = (n: ts.Node): string[] => {
    if (ts.isStringLiteralLike(n)) return [n.text];
    if (ts.isConditionalExpression(n)) return [...literals(n.whenTrue), ...literals(n.whenFalse)];
    if (ts.isAsExpression(n) || ts.isParenthesizedExpression(n)) return literals(n.expression);
    if (ts.isBinaryExpression(n)) return literals(n.right);
    return [];
  };
  const addKeys = (n: ts.Node) => {
    if (!ts.isObjectLiteralExpression(n)) return void ts.forEachChild(n, addKeys);
    for (const p of n.properties) if (p.name) keys.add(p.name.getText().replace(/['"]/g, ''));
  };
  for (const file of [
    ...files(path.join(ROOT, 'apps/api/src')),
    ...files(path.join(ROOT, 'packages/repo/src')),
  ]) {
    const source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true
    );
    const walk = (node: ts.Node) => {
      if (ts.isObjectLiteralExpression(node)) {
        const prop = (name: string) =>
          node.properties.find(
            (p): p is ts.PropertyAssignment =>
              ts.isPropertyAssignment(p) && p.name.getText() === name
          );
        const type = prop('resourceType');
        if (type && node.properties.some(p => p.name?.getText() === 'action')) {
          // '' is a read mapper's `?? ''` for a row with no type, not a kind the API records
          for (const v of literals(type.initializer)) if (v) types.add(v);
          const details = prop('details');
          if (details) addKeys(details.initializer);
        }
      }
      ts.forEachChild(node, walk);
    };
    walk(source);
  }
  return { types: [...types], keys: [...keys] };
})();

describe.each([
  ['en', en],
  ['ar', ar],
])('%s activity words', (_name, messages) => {
  it('names every kind of thing the API records', () => {
    expect(written.types.length).toBeGreaterThan(50);
    const labels = messages.audit.entityLabels as Record<string, string>;
    expect(written.types.filter(v => !labels[key(v)])).toEqual([]);
  });

  it('names every detail the API records', () => {
    expect(written.keys.length).toBeGreaterThan(150);
    const labels = messages.audit.detailLabels as Record<string, string>;
    expect(written.keys.filter(k => !labels[k])).toEqual([]);
  });
});

describe('activity details', () => {
  it('reads the reason a shopper cancelled, and what was put back, in Arabic', () => {
    const t = lookup(ar as typeof en);
    expect(activityDetail('reason', 'customer_request', t)).toBe('السبب: طلب العميل');
    expect(activityDetail('restocked', true, t)).toBe('رجع للمخزون: أيوه');
    expect(activityDetail('provider', 'bosta', t)).toBe('مزوّد الخدمة: بوسطة');
  });

  it('never rewrites a free value because another field has a word for it', () => {
    const t = lookup(ar as typeof en);
    expect(activityDetail('name', 'admin', t)).toBe('الاسم: admin');
    expect(activityDetail('slug', 'manual', t)).toBe('العنوان: manual');
  });

  it('names the detail and a known value in Arabic', () => {
    const t = lookup(ar as typeof en);
    expect(activityDetail('refundMethod', 'cash', t)).toBe('طريقة الاسترداد: كاش');
    expect(activityDetail('returnNumber', 'RET-1', t)).toBe('رقم المرتجع: RET-1');
  });

  it('reads a value in the words of its own field', () => {
    const t = lookup(ar as typeof en);
    expect(activityDetail('mode', 'act', t)).toBe('الوضع: تنفيذ');
    expect(activityDetail('mode', 'answer-only', t)).toBe('الوضع: إجابات بس');
    expect(activityDetail('topic', 'other', t)).toBe('الموضوع: حاجة تانية');
    expect(activityDetail('refundMethod', 'other', t)).toBe('طريقة الاسترداد: طريقة تانية');
  });

  it('shows a detail that has no label under its own words, never drops it', () => {
    expect(activityDetail('expectedFils', 5, lookup(ar as typeof en))).toBe('Expected fils: 5');
    expect(activityDetail('___', 'x', lookup(en))).toBe('___: x');
  });
});
