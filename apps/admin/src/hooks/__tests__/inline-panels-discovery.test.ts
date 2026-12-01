import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * COVERAGE, not parity (register row 773). inline-panels-registered.test.ts checks a hand-kept list; this one
 * DISCOVERS panels. Any admin component that is a panel/dialog/sheet (a Modal, a fixed overlay, or a show/open
 * flag) AND holds local form state (several useState + a form field) must register with the unsaved-changes
 * guard (useInlineFormGuard / useUnsavedChangesGuard / StickySaveBar). A new unregistered panel fails here.
 *
 * Two allowlists, both SHRINK-ONLY (an entry that is now registered, or no longer a candidate, fails so it gets
 * removed): EXEMPT (reason: a short action dialog, or guarded by its parent) and FOUND (real gaps, backlog).
 */
const SRC = path.join(__dirname, '../..');

const PANEL =
  /<(Modal|Dialog|Sheet|Drawer|BottomSheet)\b|fixed inset-0|role="dialog"|\b(showForm|showModal|showCreate|formOpen|isFormOpen|showAdd|isAdding|showEditor)\b/;
const FIELD = /<(input|textarea|select|Input|Textarea|Select|FormField|TextField)\b/;
const FORM_STATE =
  /useState<[^>]*(Form|Draft|Edit|Values|Input)[A-Za-z]*(\[\])?>|useState\((EMPTY|empty|INITIAL|initial|blank)\w*|useState\(\{\s*\w+:/;
const GUARD = /useInlineFormGuard\(|useUnsavedChangesGuard\(|<StickySaveBar/;

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === '__tests__') continue;
      walk(p, out);
    } else if (/\.tsx$/.test(e.name) && !/\.(test|stories)\./.test(e.name)) out.push(p);
  }
  return out;
}

/** Candidate = a panel with form fields and local form state. */
export function isPanelCandidate(src: string): boolean {
  return (
    PANEL.test(src) &&
    FIELD.test(src) &&
    (FORM_STATE.test(src) || (src.match(/useState\(/g) ?? []).length >= 3)
  );
}
export function isGuarded(src: string): boolean {
  return GUARD.test(src);
}

const EXEMPT: Record<string, string> = {
  'app/billing-events/_components/ClaimsPanel.tsx':
    'action dialog: one or two fields, submit or cancel',
  'app/billing-events/_components/HeldPaymentsPanel.tsx':
    'action dialog: one or two fields, submit or cancel',
  'app/stores/[id]/customers/[customerKey]/_components/WalletAdjustModal.tsx':
    'action dialog: amount and reason, submit or cancel',
  'app/stores/[id]/orders/[orderId]/_components/InstapayRefundButton.tsx':
    'money action dialog: confirm or cancel, nothing worth keeping',
  'app/stores/[id]/orders/[orderId]/_components/PartialRefundButton.tsx':
    'money action dialog: confirm or cancel, nothing worth keeping',
  'app/stores/[id]/orders/[orderId]/_components/RefundButton.tsx':
    'money action dialog: confirm or cancel, nothing worth keeping',
  'app/stores/[id]/orders/[orderId]/_components/PaymentLinkButton.tsx':
    'action dialog: generates a link, nothing to lose',
  'app/stores/[id]/orders/[orderId]/_components/ShipmentCard.tsx':
    'action dialog: create a shipment, submit or cancel',
  'app/stores/[id]/returns/_components/RefundMethodModal.tsx':
    'action dialog: pick a refund method, submit or cancel',
  'app/stores/[id]/wholesale-applications/_components/ApplicationDecisionModal.tsx':
    'action dialog: one decision note',
  'app/stores/[id]/stock/warehouses/[warehouseId]/page.tsx':
    'inline single-number stock adjustments, each saved on its own',
  'app/stores/[id]/shipping/_components/AreaRateEditor.tsx':
    'guarded by the shipping page StickySaveBar through onDirtyChange',
  'app/stores/[id]/merchant-keys/page.tsx':
    'secret-entry dialog: a key must not be kept around in memory for a prompt',
  'app/stores/[id]/agent-key/page.tsx': 'action dialog: one key name, submit or cancel',
  'components/auth/StepUpDialog.tsx': 'password re-entry prompt, never to be retained',
  'components/CommandPalette.tsx': 'search box, no form state worth keeping',
  'components/assistant/AssistantPanel.tsx': 'chat input, not an edit form',
};

const FOUND: Record<string, string> = {
  'app/billing-events/_components/ManualPaymentForm.tsx':
    'period fields auto-fill after mount, so the guard needs user-edit tracking first',
  'app/stores/[id]/affiliates/page.tsx': 'invite + payout modals with 9 separate useState fields',
  'app/stores/[id]/newsletter/page.tsx': 'campaign compose overlay',
  'app/stores/[id]/products/_components/MassEditModal.tsx':
    'bulk edit modal, 20 separate useState fields',
  'app/stores/[id]/returns/_components/NewReturnModal.tsx': 'new return form with a note',
  'app/stores/[id]/reviews/page.tsx': 'reply modal',
  'app/stores/[id]/staff/page.tsx': 'staff invite modal',
  'app/stores/[id]/content/page.tsx': 'not triaged: single field modal',
  'app/stores/[id]/finance/bank-reconciliation/[statementId]/page.tsx':
    'not triaged: match note overlay',
  'app/provider-activation/page.tsx': 'not triaged: note modal',
  'app/tax-verification/page.tsx': 'not triaged: decision modal',
  'app/stores/[id]/_components/AssistantModeCard.tsx': 'not triaged: single select modal',
  'app/users/[id]/page.tsx': 'page-level edit form with its own save, needs a dirty baseline',
  'components/section-design/FontsCard.tsx': 'add-font form',
};

const unguarded = walk(SRC)
  .map(p => ({
    rel: path.relative(SRC, p).split(path.sep).join('/'),
    src: readFileSync(p, 'utf8'),
  }))
  .filter(f => isPanelCandidate(f.src) && !isGuarded(f.src));

describe('inline panel coverage: every panel with form state is registered with the guard', () => {
  it('has no unregistered panel outside the allowlists', () => {
    const open = unguarded.map(f => f.rel).filter(r => !(r in EXEMPT) && !(r in FOUND));
    expect(
      open,
      `register these with useInlineFormGuard, or allowlist with a reason:\n${open.join('\n')}`
    ).toEqual([]);
  });

  it('shrink-only: an allowlisted file that is now guarded or no longer a candidate must be removed', () => {
    const still = new Set(unguarded.map(f => f.rel));
    const stale = [...Object.keys(EXEMPT), ...Object.keys(FOUND)].filter(r => !still.has(r));
    expect(stale, `remove from the allowlist:\n${stale.join('\n')}`).toEqual([]);
  });

  it('every allowlist entry carries a reason and is in one list only', () => {
    for (const [k, v] of [...Object.entries(EXEMPT), ...Object.entries(FOUND)])
      expect(v.length, k).toBeGreaterThan(10);
    for (const k of Object.keys(EXEMPT)) expect(k in FOUND, k).toBe(false);
  });

  it('detector self-test: a panel with form state is a candidate, a registered one is not', () => {
    const panel = `const [a,setA]=useState(''); const [b,setB]=useState(''); const [c,setC]=useState(''); return <Modal><input/></Modal>`;
    expect(isPanelCandidate(panel)).toBe(true);
    expect(isGuarded(panel)).toBe(false);
    expect(isGuarded(`useInlineFormGuard(open, form);${panel}`)).toBe(true);
    expect(isPanelCandidate(`const [a]=useState(''); return <input/>`)).toBe(false);
  });
});
