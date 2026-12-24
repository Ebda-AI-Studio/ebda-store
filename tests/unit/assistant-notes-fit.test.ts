// @repo-wide-guard
/**
 * The assistant reads a tool result through `compact`, which cuts every long string: a note written past the limit loses
 * its end without anyone seeing. Every note the tool files write is read from the source and must pass through whole.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { compact } from '@api/smart-layer/tools/read.tools';

const API = join(__dirname, '../../apps/api/src');
const files = ['smart-layer', 'mcp/tools'].flatMap(dir =>
  readdirSync(join(API, dir), { recursive: true, encoding: 'utf8' })
    .filter(f => f.endsWith('.ts'))
    .map(f => join(API, dir, f))
);

/** The texts an expression can be; a filled-in value stands as four digits. */
function texts(n: ts.Expression): string[] {
  if (ts.isStringLiteralLike(n)) return [n.text];
  if (ts.isTemplateExpression(n))
    return [n.head.text + n.templateSpans.map(s => `0000${s.literal.text}`).join('')];
  if (ts.isConditionalExpression(n)) return [...texts(n.whenTrue), ...texts(n.whenFalse)];
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken)
    return texts(n.left).flatMap(a => texts(n.right).map(b => a + b));
  return [];
}

function notes(file: string): Array<[string, string]> {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true
  );
  const found: Array<[string, string]> = [];
  const visit = (n: ts.Node): void => {
    if ((ts.isPropertyAssignment(n) || ts.isVariableDeclaration(n)) && n.initializer) {
      const name = n.name.getText();
      if (/note|countis/i.test(name))
        for (const t of texts(n.initializer)) found.push([`${file.slice(API.length)} ${name}`, t]);
    }
    ts.forEachChild(n, visit);
  };
  visit(source);
  return found;
}

describe('every note reaches the assistant whole', () => {
  const all = files.flatMap(notes);

  it('finds the notes', () => expect(all.length).toBeGreaterThan(5));

  it('cuts none of them', () => {
    expect(all.filter(([, t]) => compact(t) !== t).map(([where, t]) => [where, t.length])).toEqual(
      []
    );
  });
});
