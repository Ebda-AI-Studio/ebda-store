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
 * removed): EXEMPT (reason: a short action dialog, or guarded by its parent) and FOUND (real gaps, backlog; empty now).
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
/**
 * Third pattern (blind spot found on Tax > VAT registration): an inline CARD form, not a modal. A component
 * that holds several typed text fields locally and saves them with apiPut/apiPost/apiPatch has no
 * Modal/show flag, so the panel check never saw it.
 */
const API_SAVE = /\bapi(Put|Post|Patch)\s*(<[^()]*>)?\(/;
const TEXT_STATE = /useState(<string>)?\(\s*(''|""|[\w.?]+\s*\?\?\s*'')/g;
export function isCardForm(src: string): boolean {
  return FIELD.test(src) && API_SAVE.test(src) && (src.match(TEXT_STATE) ?? []).length >= 2;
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
  'app/stores/[id]/content/page.tsx': 'action dialog: one page slug, submit or cancel',
  'app/stores/[id]/finance/bank-reconciliation/[statementId]/page.tsx':
    'action dialog: one entry id, submit or cancel',
  'app/provider-activation/page.tsx': 'action dialog: one rejection note, submit or cancel',
  'app/tax-verification/page.tsx': 'action dialog: one decision reason, submit or cancel',
  'app/stores/[id]/loyalty/_components/AwardPointsModal.tsx':
    'action dialog: points and a reason, submit or cancel',
  'app/stores/[id]/orders/[orderId]/_components/ShipmentPickupPanel.tsx':
    'action panel: schedule one pickup, submit or cancel',
  'app/stores/[id]/_components/AssistantModeCard.tsx':
    'confirm dialog for a mode choice, no typed text',
  'components/CommandPalette.tsx': 'search box, no form state worth keeping',
  'components/assistant/AssistantPanel.tsx': 'chat input, not an edit form',
};

const FOUND: Record<string, string> = {
  'app/stores/[id]/payment-settings/_components/InstalmentsCard.tsx':
    'inline settings card with typed fields: needs a loaded flag, then useInlineFormGuard (backlog)',
  'app/onboarding/_components/PaymentStep.tsx':
    'onboarding wizard step with typed fields: decide whether the wizard or the step owns the guard (backlog)',
  'app/onboarding/_components/StoreStep.tsx':
    'onboarding wizard step with typed fields: decide whether the wizard or the step owns the guard (backlog)',
  'app/stores/[id]/products/[productId]/_components/Product3dModelCard.tsx':
    'inline card with alt-text fields saved with the 3D model: needs a guard (backlog)',
  'app/onboarding/_components/ProductStep.tsx':
    'onboarding wizard step with typed fields: decide whether the wizard or the step owns the guard (backlog)',
  'components/support/RequestForm.tsx':
    'support request form: a typed message is lost on leave; needs useInlineFormGuard (backlog)',
};

/**
 * Second pattern (blind spot found on AffiliateCommissionForm): a CONTROLLED form component. It has fields and
 * `onSave`/`onSubmit` + `on...Change` props, so its typed values live in the PARENT. The per-file check above
 * passes when the parent registers some other panel (a modal), so the file-level GUARD test cannot see that this
 * form is unguarded. For each such component the importing file must call useInlineFormGuard /
 * useUnsavedChangesGuard with an argument that is passed to the component as a prop value.
 */
const CONTROLLED_SAVE = /\bon(Save|Submit)\??:/;
const CONTROLLED_CHANGE = /\bon\w*Change\??:/;
const GUARD_CALL = /(?:useInlineFormGuard|useUnsavedChangesGuard)\(([\s\S]*?)\);/g;

export function isControlledForm(src: string): boolean {
  return (
    FIELD.test(src) &&
    CONTROLLED_SAVE.test(src) &&
    CONTROLLED_CHANGE.test(src) &&
    !/\buse(Inline|Unsaved)\w*Guard\(|<StickySaveBar/.test(src)
  );
}

/** True when `parent` guards a value it hands to <Name ...>. */
export function parentGuardsValue(parent: string, name: string): boolean {
  const guardArgs = [...parent.matchAll(GUARD_CALL)].map(m => m[1]).join('\n');
  if (!guardArgs) return false;
  const tags = [...parent.matchAll(new RegExp(`<${name}\\b([\\s\\S]*?)/>`, 'g'))];
  return tags.some(t =>
    [...t[1].matchAll(/\b(?!on[A-Z])\w+=\{([\w.]+)\}/g)].some(v =>
      new RegExp(`\\b${v[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(guardArgs)
    )
  );
}

const ALL = walk(SRC).map(p => ({
  rel: path.relative(SRC, p).split(path.sep).join('/'),
  base: path.basename(p, '.tsx'),
  src: readFileSync(p, 'utf8'),
}));

/** Controlled forms whose importer does not guard the value it passes in. */
const controlledUnguarded = ALL.filter(f => isControlledForm(f.src) && f.base !== 'page').filter(
  f => {
    const users = ALL.filter(u => u.rel !== f.rel && new RegExp(`<${f.base}\\b`).test(u.src));
    return users.length > 0 && !users.every(u => parentGuardsValue(u.src, f.base));
  }
);

const unguarded = walk(SRC)
  .map(p => ({
    rel: path.relative(SRC, p).split(path.sep).join('/'),
    src: readFileSync(p, 'utf8'),
  }))
  .filter(
    f =>
      (isPanelCandidate(f.src) || (isCardForm(f.src) && !/(^|\/)page\.tsx$/.test(f.rel))) &&
      !isGuarded(f.src)
  );

describe('inline panel coverage: every panel with form state is registered with the guard', () => {
  it('has no unregistered panel outside the allowlists', () => {
    const open = unguarded.map(f => f.rel).filter(r => !(r in EXEMPT) && !(r in FOUND));
    expect(
      open,
      `register these with useInlineFormGuard, or allowlist with a reason:\n${open.join('\n')}`
    ).toEqual([]);
  });

  it('has no controlled form whose parent leaves its values unguarded', () => {
    const open = controlledUnguarded.map(f => f.rel).filter(r => !(r in EXEMPT) && !(r in FOUND));
    expect(
      open,
      `the parent must call useInlineFormGuard(<open>, <value passed to the form>) or the form must be allowlisted:\n${open.join('\n')}`
    ).toEqual([]);
  });

  it('shrink-only: an allowlisted file that is now guarded or no longer a candidate must be removed', () => {
    const still = new Set([...unguarded, ...controlledUnguarded].map(f => f.rel));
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
    // an inline card form with typed fields and an API save is caught too
    const card = `const [t,setT]=useState(''); const [n,setN]=useState(p?.name ?? ''); apiPut(u,{t,n}); return <input/>`;
    expect(isCardForm(card)).toBe(true);
    expect(isCardForm(`const [t]=useState(''); apiPut(u); return <input/>`)).toBe(false);
  });

  it('detector self-test: a controlled form is caught unless the parent guards the value it passes', () => {
    const form = `props: { config: C; onConfigChange: (c: C) => void; onSave: () => void } <input/>`;
    expect(isControlledForm(form)).toBe(true);
    expect(isControlledForm(`useInlineFormGuard(true, v); ${form}`)).toBe(false);
    const jsx = `<CommissionForm config={config} onSave={save} />`;
    expect(parentGuardsValue(jsx, 'CommissionForm')).toBe(false);
    // a guard for something else (a modal) must not count
    expect(parentGuardsValue(`useInlineFormGuard(open, { a });\n${jsx}`, 'CommissionForm')).toBe(
      false
    );
    expect(
      parentGuardsValue(`useInlineFormGuard(!loading, config);\n${jsx}`, 'CommissionForm')
    ).toBe(true);
    const member = `<SmsCard config={configs.sms} onSave={s} />`;
    expect(
      parentGuardsValue(`useInlineFormGuard(ok, configs.sms, id);\n${member}`, 'SmsCard')
    ).toBe(true);
    expect(
      parentGuardsValue(`useInlineFormGuard(ok, configs.push, id);\n${member}`, 'SmsCard')
    ).toBe(false);
  });
});
