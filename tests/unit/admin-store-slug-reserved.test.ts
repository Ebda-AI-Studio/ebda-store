/** A platform host label can never become a merchant store through the super-admin edit route either. */
import { describe, it, expect } from 'vitest';
import { isReservedSlug, RESERVED_SLUGS } from '@ebda/shared';
import ts from 'typescript';
import { code, nodesOf, parseFile } from './helpers/ast-query';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';

describe('reserved slugs cover the hosts that serve platform surfaces', () => {
  it.each(['wa', 'accounts', 'api', 'app', 'orders', 'whatsapp', 'status', 'help', 'docs'])(
    '%s is reserved',
    s => {
      expect(isReservedSlug(s)).toBe(true);
      expect((RESERVED_SLUGS as readonly string[]).includes(s)).toBe(true);
    }
  );

  it('the super-admin store edit refuses a CHANGE to a reserved slug but never an unchanged one (no schema-level refine)', () => {
    // Structural, not behavioural: the route is a module-private handler of a router file that boots the whole admin router.
    const file = resolve(__dirname, '../../apps/api/src/routes/admin.routes.ts');
    const sf = parseFile(file);
    const decl = nodesOf(sf).find(
      (n): n is ts.VariableDeclaration =>
        ts.isVariableDeclaration(n) && code(n.name) === 'updateStoreAdminSchema'
    )!;
    expect(decl).toBeDefined();
    const slug = nodesOf(decl.initializer!).find(
      (n): n is ts.PropertyAssignment => ts.isPropertyAssignment(n) && code(n.name) === 'slug'
    )!;
    const refines = nodesOf(slug.initializer).filter(
      (n): n is ts.CallExpression =>
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        n.expression.name.text === 'refine'
    );
    expect(refines).toHaveLength(0);
    const src = readFileSync(file, 'utf8');
    expect(src).toMatch(/slug !== undefined && slug !== before\?\.slug && isReservedSlug\(slug\)/);
  });

  it('a refused rename closes no claim: closeClaimsOnSlugGrant runs only AFTER the reserved refusal', () => {
    const src = readFileSync(
      resolve(__dirname, '../../apps/api/src/routes/admin.routes.ts'),
      'utf8'
    );
    const refusal = src.indexOf("throw new AppError(400, 'SLUG_RESERVED'");
    const route = src.indexOf("'/stores/:id',\n  requireRole('super_admin')");
    const close = src.indexOf('closeClaimsOnSlugGrant(req.user!.userId, slug)', route);
    expect(route).toBeGreaterThan(-1);
    expect(refusal).toBeGreaterThan(route);
    expect(close).toBeGreaterThan(refusal);
    expect(src.slice(route, refusal)).not.toContain('closeClaimsOnSlugGrant');
  });
});
