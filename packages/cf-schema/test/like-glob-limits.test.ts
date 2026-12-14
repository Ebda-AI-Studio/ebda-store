// workerd rejects a LIKE/GLOB pattern longer than 50 bytes when the statement RUNS ("pattern too complex"),
// so an oversize CHECK is invisible to node:sqlite and fails every insert on a real Durable Object
// (2026-10-25: product_option_values_swatch_hex_format, a 67-byte GLOB). Same limit as generate.mjs asserts.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationFiles, openDb } from './helpers';

describe('LIKE / GLOB pattern length', () => {
  it('no shipped migration holds a pattern over 50 bytes', () => {
    const over: string[] = [];
    for (const target of ['store', 'platform'] as const)
      for (const f of migrationFiles(target))
        for (const m of fs
          .readFileSync(f, 'utf8')
          .matchAll(/\b(?:NOT\s+)?(?:GLOB|LIKE)\s+'((?:[^']|'')*)'/gi))
          if (Buffer.byteLength(m[1].replace(/''/g, "'")) > 50) over.push(`${f}: ${m[0]}`);
    expect(over).toEqual([]);
  });

  // Runtime SQL (2026-11-30, P1): `LIKE '<orderId>:partial:%:cogs'` was 51 bytes for a uuid order id, the DO threw inside the
  // refund transaction and the refund booked nothing; every test id was short ('o1'). Scan the runtime query sources and
  // substitute a real 36-char id for every `${...}` hole and every `col ||` operand.
  const UUID = '0'.repeat(36);
  const roots = [
    path.resolve(__dirname, '../../repo/src'),
    path.resolve(__dirname, '../../../apps/api/src'),
  ];
  const walk = (d: string): string[] =>
    fs.readdirSync(d, { withFileTypes: true }).flatMap(x => {
      const f = path.join(d, x.name);
      if (x.isDirectory()) return walk(f);
      return /\.ts$/.test(x.name) && !/\.(test|spec)\.ts$/.test(x.name) ? [f] : [];
    });
  const bytes = (s: string) => Buffer.byteLength(s.replace(/\$\{[^}]*\}/g, UUID));

  it('no runtime LIKE / GLOB pattern built from an id can exceed 50 bytes (36-char uuid substituted)', () => {
    const over: string[] = [];
    for (const f of roots.flatMap(walk)) {
      const src = fs.readFileSync(f, 'utf8');
      // (1) a LIKE/GLOB statement and the bound-value array / call that follows it: a wildcard template with a `${}` hole
      for (const k of src.matchAll(/\b(?:GLOB|LIKE)\b/gi)) {
        const win = src.slice(k.index, k.index + 700);
        const open = win.indexOf('[');
        if (open < 0) continue;
        let depth = 0;
        let end = open;
        for (; end < win.length; end++) {
          if (win[end] === '[') depth++;
          else if (win[end] === ']' && --depth === 0) break;
        }
        for (const m of win.slice(open, end).matchAll(/`([^`\s]*\$\{[^`\s]*)`/g))
          if (/[%*]/.test(m[1].replace(/\$\{[^}]*\}/g, '')) && bytes(m[1]) > 50)
            over.push(`${path.relative(process.cwd(), f)}: \`${m[1]}\` = ${bytes(m[1])} bytes`);
      }
      // (2) a column concatenated with a literal: LIKE o.id || ':partial:%'
      for (const m of src.matchAll(/\b(?:GLOB|LIKE)\s+[\w.]+\s*\|\|\s*'((?:[^']|'')*)'/gi))
        if (UUID.length + Buffer.byteLength(m[1]) > 50)
          over.push(
            `${path.relative(process.cwd(), f)}: ${m[0]} = ${UUID.length + m[1].length} bytes`
          );
      // (3) a plain literal pattern
      for (const m of src.matchAll(/\b(?:GLOB|LIKE)\s+'((?:[^']|'')*)'/gi))
        if (Buffer.byteLength(m[1].replace(/''/g, "'")) > 50)
          over.push(`${path.relative(process.cwd(), f)}: ${m[0]}`);
    }
    expect(over).toEqual([]);
  });

  it('the swatch hex CHECK still accepts #rrggbb in either case and refuses everything else', () => {
    const db = openDb('store');
    const ok = (hex: string | null) => {
      db.exec('PRAGMA foreign_keys = OFF');
      db.exec(`DELETE FROM product_option_values`);
      db.prepare(
        `INSERT INTO product_option_values (id, option_id, value, swatch_hex) VALUES ('v', 'o', 'x', ?)`
      ).run(hex);
    };
    for (const good of ['#a1b2c3', '#A1B2C3', '#aBc123', null])
      expect(() => ok(good), String(good)).not.toThrow();
    for (const bad of ['#a1b2c', '#a1b2c3d', 'a1b2c3d', '#g1b2c3', '# 1b2c3', '#a1b2c3\n'])
      expect(() => ok(bad), bad).toThrow(/CHECK/);
  });
});
