/**
 * Register row 4204: a refused request read as "nothing here yet". Two source checks over EVERY admin file:
 *   1. every "nothing here" text must sit behind a check of the failed load: inside LoadedList / PageState, in the other arm of a
 *      condition on the error, or after an early return for it. When a child file only draws the text and its page does the read,
 *      the place where the page uses that child is checked instead (that is how a dozen screens were missed at first).
 *   2. a read that throws its error away (`const { data } = await apiGet...`) is counted per file. The counts are a ceiling, not a
 *      clearance: a new one fails, and a fixed one must be taken off.
 * What this cannot see: an error that is kept but never shown, and a text that is not one of the names in EMPTY_KEY. The screens
 * themselves are opened with a refused request in list-load-failure.test.tsx and form-load-failure.test.tsx (apps/admin).
 * Mutation: drop LoadedList from campaigns/page.tsx, or put `const { data } = await apiGet` back in cod-reconciliation/page.tsx: red.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = resolve(__dirname, '../../apps/admin/src');

/** Empty texts that are not behind a check of an error in the source, each read once: why a failed load cannot reach it. */
const NOT_A_FAILED_LOAD: Record<string, string> = {
  // The list is null until a read works, so the empty text needs an answer.
  'app/stores/[id]/finance/expenses/page.tsx': 'drawn only once expenses were read',
  'app/stores/[id]/finance/journal/page.tsx': 'drawn only once entries were read',
  'app/stores/[id]/finance/reports/page.tsx': 'drawn from a report that was read',
  'app/stores/[id]/gold-rates/page.tsx': 'drawn only once the rates were read',
  'app/stores/[id]/returns/_components/NewReturnModal.tsx': 'found is null until a search works',
  'app/stores/[id]/size-charts/_components/SizeChartLinks.tsx':
    'found is null until a search works',
  'app/stores/[id]/stock/history/page.tsx': 'drawn only once rows were read',
  'app/stores/[id]/stock/inventory/page.tsx': 'drawn only once products were read',
  'app/stores/[id]/stock/scan/page.tsx': 'drawn from an open count session',
  'app/stores/[id]/ai-tools/_components/AiSweepResultsPanels.tsx': 'a panel needs its own data',
  'app/stores/[id]/bulk/shopify-import/[jobId]/page.tsx': 'drawn from a job that was read',
  'app/stores/[id]/customers/[customerKey]/page.tsx': 'an address line of a customer that was read',
  'app/stores/[id]/domain/page.tsx': 'the store was read; it has no domain',
  'app/stores/[id]/orders/[orderId]/page.tsx': 'parts of an order that was read',
  'app/stores/[id]/page.tsx': 'a field of a store that was read',
  'app/tax-verification/page.tsx': 'documents of a profile that was read',
  'components/ProviderVerificationSection.tsx': 'the history of a provider row that was read',
  'components/insights/SalesForecast.tsx': 'drawn from a forecast that was read',
  // The check is there, in a shape the scan does not know.
  'app/closed-stores/page.tsx': 'on an error the empty state is the error with a retry',
  'app/stores/[id]/customers/page.tsx':
    'the table is not drawn on an error; the text is built above it',
  'app/stores/[id]/content/[slug]/page.tsx': 'loadState tells missing from failed',
  'app/stores/[id]/products/best-sellers/order/page.tsx':
    'words for ProductReorderPage, which checks',
  'app/stores/[id]/products/new-arrivals/order/page.tsx':
    'words for ProductReorderPage, which checks',
  'app/stores/[id]/shipping-carriers/page.tsx': 'ShipmentsTable takes the error and wraps its rows',
  'app/stores/[id]/bulk/catalog-import/[jobId]/page.tsx': 'a field of a row that was read',
  // The text is about what the user picked or typed, not about a read.
  'app/login/page.tsx': 'the sign-up link',
  'app/not-found.tsx': 'search over a built-in index',
  'app/stores/[id]/settings/page.tsx': 'search over a built-in index',
  'app/stores/[id]/branding/page.tsx': 'the order of links in a form that was read',
  'app/stores/[id]/builder/_components/SectionTypographyField.tsx': 'a built-in font list',
  'app/stores/[id]/bulk/page.tsx': 'the rows of the file the merchant chose',
  'app/stores/[id]/bundles/_components/BundleItemPicker.tsx': 'the items picked so far',
  'app/stores/[id]/codes/_qr/_components/TargetPicker.tsx': 'the store has no WhatsApp number',
  'app/stores/[id]/content/page.tsx': 'a fixed hint above the list',
  'app/stores/[id]/merchant-keys/page.tsx': 'a key without scopes',
  'app/stores/[id]/orders/new/page.tsx': 'the items picked so far',
  'app/stores/[id]/products/_components/MassEditModal.tsx': '"no change" options and the selection',
  'app/stores/[id]/stock/reorder/rules/page.tsx': 'the "no supplier" option',
  'app/onboarding/_components/BillingStep.tsx': 'drawn from the state the flow already read',
  'app/stores/[id]/billing/page.tsx': 'words of the no-card payment choice',
  'app/tax-archive/page.tsx': 'a store row without live figures',
  'components/AdminLayout.tsx': 'the assistant before its first message',
  'components/assistant/AssistantDock.tsx': 'the assistant before its first message',
  'components/FeatureUpgradeGate.tsx': 'a feature no plan sells',
  'components/FooterLinksEditor.tsx': 'the links of a form that was read',
  // A known fault, owned elsewhere: take the line off when that work lands.
  'app/account/security/page.tsx': 'FAULT: passkeys and phone say "none"; a sign-in screen, own PR',
};

/** `const { data } = await apiGet...` per file: reads whose failure nobody is told about. May only shrink. */
const DROPPED_ERRORS: Record<string, number> = {
  'app/billing-events/_components/ManualPaymentForm.tsx': 1,
  'app/onboarding/_components/BillingStep.tsx': 1,
  'app/onboarding/_components/OnboardingFlow.tsx': 2,
  'app/signup/page.tsx': 1,
  'app/stores/[id]/_components/GoldRateBanner.tsx': 1,
  'app/stores/[id]/_components/ScopePicker.tsx': 1,
  'app/stores/[id]/affiliates/page.tsx': 1,
  'app/stores/[id]/ai-tools/page.tsx': 2,
  'app/stores/[id]/billing/page.tsx': 4,
  'app/stores/[id]/bundles/page.tsx': 2,
  'app/stores/[id]/campaigns/[campaignId]/page.tsx': 1,
  'app/stores/[id]/campaigns/page.tsx': 1,
  'app/stores/[id]/categories/page.tsx': 2,
  'app/stores/[id]/codes/_qr/_components/TargetPicker.tsx': 1,
  'app/stores/[id]/coupons/page.tsx': 1,
  'app/stores/[id]/customers/[customerKey]/_components/CustomerWalletCard.tsx': 1,
  'app/stores/[id]/customers/[customerKey]/page.tsx': 1,
  'app/stores/[id]/domain/page.tsx': 1,
  'app/stores/[id]/features/FeatureMatrix.tsx': 1,
  'app/stores/[id]/finance/bank-reconciliation/import/page.tsx': 1,
  'app/stores/[id]/finance/dashboard/page.tsx': 1,
  'app/stores/[id]/finance/expenses/new/page.tsx': 4,
  'app/stores/[id]/finance/fx-rates/page.tsx': 1,
  'app/stores/[id]/finance/journal/new/page.tsx': 1,
  'app/stores/[id]/finance/payouts/new/page.tsx': 1,
  'app/stores/[id]/loyalty/page.tsx': 1,
  'app/stores/[id]/orders/[orderId]/_components/CourierHint.tsx': 1,
  'app/stores/[id]/orders/[orderId]/_components/OrderCodRiskCard.tsx': 1,
  'app/stores/[id]/orders/[orderId]/_components/OrderEtaCard.tsx': 1,
  'app/stores/[id]/orders/[orderId]/_components/ShipmentPickupPanel.tsx': 1,
  'app/stores/[id]/orders/[orderId]/page.tsx': 1,
  'app/stores/[id]/products/[productId]/edit/page.tsx': 1,
  'app/stores/[id]/products/[productId]/recommendations/_components/AutoRecommendationsSwitch.tsx': 1,
  'app/stores/[id]/products/[productId]/variants/_components/OptionSwatchesEditor.tsx': 1,
  'app/stores/[id]/products/[productId]/variants/_components/SimpleVariantsForm.tsx': 2,
  'app/stores/[id]/products/_components/MassEditModal.tsx': 1,
  'app/stores/[id]/products/new/page.tsx': 2,
  'app/stores/[id]/products/page.tsx': 1,
  'app/stores/[id]/promotions/page.tsx': 1,
  'app/stores/[id]/pwa/_hooks/usePwaSettings.ts': 1,
  'app/stores/[id]/returns/_hooks/useReturns.ts': 1,
  'app/stores/[id]/settings/page.tsx': 3,
  'app/stores/[id]/shipping/_components/AreaRateEditor.tsx': 1,
  'app/stores/[id]/stock/scan/page.tsx': 2,
  'app/stores/[id]/stock/warehouses/[warehouseId]/page.tsx': 1,
  'app/stores/[id]/tax/_components/TaxVerificationCard.tsx': 1,
  'app/stores/[id]/wallet/page.tsx': 1,
  'app/stores/new/_components/SuccessScreen.tsx': 1,
  'app/tax-archive/[storeId]/page.tsx': 1,
  'components/admin-layout/LaunchReadinessChip.tsx': 1,
  'components/billing/BillingStatusBanner.tsx': 1,
  'components/billing/usePlanMeters.ts': 2,
  'components/instapay/InstapayReceiptForm.tsx': 1,
  'components/legal/LegalNoticeBanner.tsx': 2,
  'components/legal/OwnerConsentGate.tsx': 1,
  'contexts/StoreContext.tsx': 1,
  'hooks/useNarration.ts': 1,
  'hooks/useStoreHasGold.ts': 1,
  'hooks/useWholesalePending.ts': 1,
  'lib/collect-pages.ts': 1,
  'lib/provider-activation.ts': 1,
  'lib/push-opt-in.ts': 1,
};

const EMPTY_KEY =
  /^(.*\.)?(empty\w*|no[A-Z]\w*|none\w*|nothing\w*|notFound\w*|waiting|customEmpty)(\.\w+)?$/;
const ERROR = /error|fail|refus|denied|forbidden|\berr\b|[a-z]Err\b|=== '(?:ready|empty|loaded)'/i;
const DROPPED =
  /const \{ data(?:: \w+)? \} = await (?:api(?:Get|GetPage)|list\w+|get\w+|fetch\w+)\b|\.then\(\s*\(\{ data(?:: \w+)? \}\)/g;
const EMPTY_TAG = /^(EmptyState|EmptyCard)$/;
const WRAPPERS = /^(LoadedList|PageState)$/;
/** Attributes that carry a word, not a "nothing here" block. */
const WORD_ATTRIBUTE = /^(placeholder|aria-label|label|badge|title|message|description)$/;

const files = (readdirSync(SRC, { recursive: true }) as string[])
  .filter(f => /\.tsx?$/.test(f) && !/\.test\./.test(f))
  .map(f => join(SRC, f));
const text = new Map(files.map(f => [f, readFileSync(f, 'utf8')]));
const name = (f: string) => relative(SRC, f).split('\\').join('/');

const trees = new Map(
  files
    .filter(f => f.endsWith('.tsx'))
    .map(f => [
      f,
      ts.createSourceFile(f, text.get(f) ?? '', ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX),
    ])
);

function walk(node: ts.Node, visit: (n: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, child => walk(child, visit));
}

function tagOf(n: ts.Node | undefined): string {
  if (n && ts.isJsxElement(n)) return n.openingElement.tagName.getText();
  if (n && ts.isJsxSelfClosingElement(n)) return n.tagName.getText();
  return '';
}

/** `t('empty')` that ends up on the screen: not a toast argument, not a word in an attribute. */
function drawn(n: ts.Node): boolean {
  for (let q = n.parent; q; q = q.parent) {
    if (ts.isJsxExpression(q)) {
      if (!ts.isJsxAttribute(q.parent) || !WORD_ATTRIBUTE.test(q.parent.name.getText()))
        return true;
      const owner = q.parent.parent.parent;
      const tag =
        ts.isJsxOpeningElement(owner) || ts.isJsxSelfClosingElement(owner)
          ? owner.tagName.getText()
          : '';
      return EMPTY_TAG.test(tag);
    }
    if (ts.isCallExpression(q) && !/\.map$/.test(q.expression.getText())) return false;
    if (ts.isFunctionDeclaration(q) || ts.isFunctionExpression(q)) return false;
  }
  return false;
}

function isEmptyText(n: ts.Node): boolean {
  if (EMPTY_TAG.test(tagOf(n))) return true;
  return (
    ts.isCallExpression(n) &&
    ts.isIdentifier(n.expression) &&
    /^t[A-Z]?\w*$/.test(n.expression.text) &&
    n.arguments.length > 0 &&
    ts.isStringLiteralLike(n.arguments[0]) &&
    EMPTY_KEY.test(n.arguments[0].text) &&
    drawn(n)
  );
}

function behindErrorCheck(n: ts.Node): boolean {
  for (let child = n, q = n.parent; q; child = q, q = q.parent) {
    if (WRAPPERS.test(tagOf(q))) return true;
    if (ts.isConditionalExpression(q) && child !== q.condition && ERROR.test(q.condition.getText()))
      return true;
    if (ts.isBinaryExpression(q) && child === q.right && ERROR.test(q.left.getText())) return true;
    if (ts.isIfStatement(q) && child !== q.expression && ERROR.test(q.expression.getText()))
      return true;
    if (ts.isBlock(q)) {
      for (const s of q.statements) {
        if (s === child) break;
        if (
          ts.isIfStatement(s) &&
          ERROR.test(s.expression.getText()) &&
          /\breturn\b/.test(s.thenStatement.getText())
        )
          return true;
      }
    }
  }
  return false;
}

function componentOf(n: ts.Node): string | null {
  for (let q = n.parent; q; q = q.parent) {
    const id = ts.isFunctionDeclaration(q) || ts.isVariableDeclaration(q) ? q.name : undefined;
    if (id && ts.isIdentifier(id) && /^[A-Z]/.test(id.text)) return id.text;
  }
  return null;
}

/** Where each component is used, by `file#Component`. */
const uses = new Map<string, Array<[string, ts.Node]>>();
/** Components that ask the API themselves. */
const readers = new Set<string>();
for (const [f, tree] of trees) {
  const imported = new Map<string, string>();
  for (const s of tree.statements) {
    if (!ts.isImportDeclaration(s) || !s.importClause) continue;
    const spec = (s.moduleSpecifier as ts.StringLiteral).text;
    const base = spec.startsWith('@/')
      ? join(SRC, spec.slice(2))
      : spec.startsWith('.')
        ? resolve(dirname(f), spec)
        : null;
    const target = base && [`${base}.tsx`, join(base, 'index.tsx')].find(p => trees.has(p));
    if (!target) continue;
    const named = s.importClause.namedBindings;
    if (named && ts.isNamedImports(named))
      for (const e of named.elements)
        imported.set(e.name.text, `${target}#${(e.propertyName ?? e.name).text}`);
  }
  walk(tree, n => {
    const tag = tagOf(n);
    if (tag) {
      const key = imported.get(tag) ?? `${f}#${tag}`;
      uses.set(key, [...(uses.get(key) ?? []), [f, n]]);
    }
    if (ts.isCallExpression(n) && /^api(Get|GetPage|Fetch)$/.test(n.expression.getText()))
      readers.add(`${f}#${componentOf(n) ?? ''}`);
  });
}

/** Files where an empty text is not behind a check of the failed load. */
function unchecked(): string[] {
  const found = new Set<string>();
  const check = (f: string, n: ts.Node, depth: number): void => {
    if (behindErrorCheck(n)) return;
    const component = componentOf(n);
    const key = `${f}#${component ?? ''}`;
    const usedAt = uses.get(key) ?? [];
    if (component && !readers.has(key) && usedAt.length > 0 && depth < 4) {
      // The page shell and the shared translate button are on every screen; their own texts are checked at the source.
      if (component === 'AdminLayout' || component === 'AITranslateMissingButton') return;
      for (const [file, node] of usedAt) check(file, node, depth + 1);
      return;
    }
    found.add(name(f));
  };
  for (const [f, tree] of trees)
    walk(tree, n => {
      if (isEmptyText(n)) check(f, n, 0);
    });
  return [...found].sort();
}

describe('admin: a failed load is not an empty list', () => {
  it('finds the empty texts (guards the scan itself)', () => {
    let count = 0;
    for (const tree of trees.values()) walk(tree, n => void (isEmptyText(n) && count++));
    expect(count).toBeGreaterThan(150);
  });

  it('every "nothing here" text sits behind a check of the failed load', () => {
    expect(unchecked()).toEqual(Object.keys(NOT_A_FAILED_LOAD).sort());
  });

  it('no new read throws its error away', () => {
    const found = Object.fromEntries(
      files
        .map(f => [name(f), (text.get(f)?.match(DROPPED) ?? []).length] as const)
        .filter(([, n]) => n > 0)
        .sort(([a], [b]) => (a < b ? -1 : 1))
    );
    expect(found).toEqual(DROPPED_ERRORS);
  });
});
