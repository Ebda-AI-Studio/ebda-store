/**
 * The Ebda Store adapter for the Smart Layer engine (plan 4 Tasks A15/A16). It holds no model logic: it wires the engine to this product's
 * bindings (Workers AI, Vectorize, the store's own StoreDO journal, D1 switches, the AI usage meter) and to the Merchant MCP read handlers.
 * Everything that calls Workers AI through the engine lives under `apps/api/src/smart-layer/` (the `smart-layer-bypass` guard allowlist).
 */
import {
  BUDGET,
  NOT_COVERED_REPLY,
  checkBindingClaims,
  resolveModels,
  francoToArabic,
  type AiBinding,
  type BindingSource,
  type RefCheck,
  type RegistryView,
  type SmartLayerAdapter,
  type ToolSpec,
  type TurnCtx,
} from '@ebda/shared/smart-layer';
import { storeHost } from '@ebda/shared';
import { cfBindings } from '../cf/bindings';
import { storeDb, storeSmartLayer } from '../lib/repo-factory';
import { readInStoreContext } from '../lib/store-scoped-read';
import { customerRefOf } from '../mcp/tools/admin-read-customers-marketing.tools';
import { aggregateCustomers } from '../services/customer-aggregate.service';
import { planService } from '../services/plan.service';
import { guardAssistantAi, hasEmptySlot, isFranco, plainAnswer, questionPart } from './ai-guard';
import { evidenceOf, finishAnswer, guideSteps } from './answer-finish';
import { cancellableOrder } from './cancel-chip';
import { storeControls } from './controls';
import { withCustomerFigures } from './customer-figures';
import { hiddenScreens, namesHidden, openReadTools } from './deferred-screens';
import { storeHandoff } from './handoff';
import type { TurnMeter } from './token-budget';
import {
  helpCorpus,
  helpDeps,
  helpFigureSources,
  helpSearch,
  wholeGuides,
  type HelpCorpus,
  type HelpDeps,
} from './help-index';
import { storeQuota } from './quota';
import { storeRegistry } from './registry';
import { doStorage } from './storage-do';
import { isProven } from './proven-changes';
import { changeTools } from './tools/change-tools';
import { forUndoing } from './tools/kit';
import type { ToolDeps } from './tools/read.tools';

// pq-allow(unused-export): imported by tests/unit/assistant-adapter.test.ts
export const ASSISTANT_CAPABILITY = 'ai.merchant-assistant';
const REF_MODELS: Record<string, 'product' | 'order' | 'customer'> = {
  product: 'product',
  order: 'order',
  customer: 'customer',
};
const SECURE: Record<string, string | null> = {
  password: 'account.password',
  card: 'billing.pay-card',
  api_key: 'mcp.read-tools',
  meta_token: null,
  cf_token: null,
  jwt: null,
  private_key: null,
};

export type StoreAdapterDeps = {
  storeId: string;
  /** Overrides for tests (a scripted model needs none of them). */
  help?: HelpDeps;
  corpus?: HelpCorpus;
  registry?: RegistryView;
  ai?: AiBinding;
  /** The turn's language from the merchant's question (`questionLocale`); the model guard answers and validates in it. */
  locale?: 'ar' | 'en';
  tools?: Partial<
    Pick<ToolDeps, 'read' | 'plans' | 'setupGuide' | 'deliveryRates' | 'findProducts'>
  >;
  /** Undo only: every change tool, so a change made by a tool that is off now can still be put back. A turn or a new card never sets it. */
  undoing?: boolean;
  /** Test seam: replaces the write tools (production never sets it). */
  changeTools?: ToolSpec[];
  quota?: Parameters<typeof storeQuota>[1];
  controls?: Parameters<typeof storeControls>[1];
  checkRef?: (storeId: string, r: RefCheck) => Promise<boolean>;
  /** The guard gave the plain "could not answer" sentence this turn (the route records the turn as failed). */
  onFallback?: () => void;
  /** The order whose cancel chip the guard kept this turn (cancel-chip.ts): the route fills the screen path with it. */
  onCancelChip?: (orderId: string) => void;
  /** The turn's output-token meter (token-budget.ts): checked before every model call. */
  meter?: TurnMeter;
};

const egp = (minor: number | null): string => String(Math.round(minor ?? 0) / 100);

async function refExists(storeId: string, r: RefCheck): Promise<boolean> {
  // The reference list_customers gives (an account id or a guest's hash), not a CRM id. Looked up in this store's own customer list, the one
  // admin_get_customer reads right after; both take it from the store's five-minute cache.
  if (r.kind === 'customer-ref')
    return readInStoreContext(storeId, async () =>
      (await aggregateCustomers(storeId)).customers.some(c => customerRefOf(c) === r.id)
    );
  const model = REF_MODELS[r.kind];
  if (!model) return false; // an unknown kind fails closed
  const db = await storeDb(storeId);
  const where = { where: { id: r.id }, select: { id: true } };
  const row =
    model === 'product'
      ? await db.product.findFirst(where)
      : model === 'order'
        ? await db.order.findFirst(where)
        : await db.customer.findFirst(where);
  return !!row;
}

export function storeAdapter(d: StoreAdapterDeps): SmartLayerAdapter {
  const help = d.help ?? helpDeps();
  const registry = d.registry ?? storeRegistry();
  const storage = doStorage(async (op, args) => (await storeSmartLayer(d.storeId))(op, args));
  // A Franco question ("ezay aghayar sorat el montag") is embedded with its Arabic-letter reading beside it: the guides are Arabic and English, and
  // a question in Latin letters found none (live 2026-12-07: "no confirmed answer in the help guide" for a guide that exists).
  const searchHelp = async (q: string, locale: TurnCtx['locale'], k: number) =>
    wholeGuides(
      await helpSearch(
        help,
        // the first line is what the merchant typed (follow-up.ts may add the subject in Arabic letters below it)
        isFranco(q.split('\n')[0]!) ? `${q}\n${q.split(/\s+/).map(francoToArabic).join(' ')}` : q,
        locale,
        k
      ),
      locale,
      d.corpus
    );
  const reads = withCustomerFigures(
    openReadTools({
      helpSearch: searchHelp,
      registry,
      assistantCapability: ASSISTANT_CAPABILITY,
      ...(d.tools ?? {}),
    })
  );
  const tools = [
    ...reads.tools,
    // Off by default: only the changes on the proven list exist for a turn, a card and a confirm (proven-changes.ts).
    ...(d.changeTools ??
      (d.undoing
        ? changeTools().map(forUndoing)
        : changeTools().filter(t => t.policy === 'free' || isProven(t.name)))),
  ];
  // read once: the adapter lives for one request
  let hidden: ReturnType<typeof hiddenScreens> | undefined;
  const notOpen = () => (hidden ??= hiddenScreens(d.storeId, registry));
  // A customer's sum is never a source for a charge: set by `finish` when a sentence it kept would pass the engine's claim check only on such a
  // sum without being about a customer; the engine then gets no customer figure at all this turn.
  let sumBacksAFee = false;
  const finish = async (
    text: string,
    inputs: Record<string, unknown>,
    locale: TurnCtx['locale'],
    truncated: boolean
  ) => {
    const msgs = (inputs.messages ?? []) as Array<Record<string, unknown>>;
    const asked = msgs.filter(m => m.role === 'user').at(-1)?.content;
    const ctx = { storeId: d.storeId } as TurnCtx;
    // A source that cannot be read backs nothing (the engine takes the same view).
    const [all, domains] = await Promise.all([
      adapter.bindingSources(ctx).catch(() => []),
      adapter.merchantDomains(ctx).catch(() => []),
    ]);
    const trustOf = (name: string) => tools.find(t => t.name === name)?.resultTrust;
    const closed = await notOpen();
    let droppedHidden = false;
    const hides = (s: string) => {
      const hit = namesHidden(s, closed);
      droppedHidden ||= hit;
      return hit;
    };
    // Customer sums back a sentence about a customer and nothing else.
    const theirs = reads.source();
    const sources = all.filter(s => !theirs.some(t => t.key === s.key));
    const ev = evidenceOf(msgs, questionPart(typeof asked === 'string' ? asked : ''), trustOf);
    const alsoFacts = reads.factsFor;
    const done = finishAnswer(
      text,
      { registry, sources, domains, hides, alsoFacts },
      ev,
      locale,
      hasEmptySlot,
      truncated
    );
    // The engine takes the sums as SOURCES, for the whole answer, and a source also backs billing and legal claims. If a sentence that stayed
    // would pass that way but not on the sums as ordinary facts about a customer, the engine gets no customer sum at all.
    if (theirs.length) {
      const cut = (s: string, from: BindingSource[], facts: string[]) =>
        checkBindingClaims(s, from, facts, ev.typedFacts).removed.length;
      const borrows = done.text
        .split(/(?<=[.!?؟])(?=\s)|\n/)
        .some(
          s =>
            cut(s, [...sources, ...theirs], ev.facts) <
            cut(s, sources, [...ev.facts, ...alsoFacts(s)])
        );
      if (borrows) sumBacksAFee = true;
    }
    // asked only about a screen the shop does not have: say we have nothing on it, in the engine's own words, never "could not finish"
    return done.damaged && droppedHidden
      ? { text: NOT_COVERED_REPLY[locale], damaged: false }
      : done;
  };
  const adapter: SmartLayerAdapter = {
    product: 'store',
    registry: () => registry,
    tools: () => tools,
    helpSearch: searchHelp,
    async bindingSources(): Promise<BindingSource[]> {
      // Typed sources for the binding-claim rail: the plans the billing page sells, the free cap, and the figures the help guides state.
      const plans = await (d.tools?.plans ?? (() => planService.listPlans({ publicOnly: true })))();
      return [
        ...plans.map(
          (p): BindingSource => ({
            kind: 'plan',
            key: p.code,
            text: { ar: p.nameAr, en: p.nameEn },
            values: [
              p.nameAr,
              p.nameEn,
              ...(p.priceMonthlyMinor === null ? [] : [egp(p.priceMonthlyMinor)]),
              ...(p.priceYearlyMinor === null ? [] : [egp(p.priceYearlyMinor)]),
            ],
          })
        ),
        {
          kind: 'limit',
          key: 'assistant-free-turns',
          text: { ar: 'رسايل المساعد المجانية في اليوم', en: 'Free assistant messages per day' },
          values: [String(BUDGET.freeTurnsPerStorePerDay)],
        },
        ...(await helpFigureSources(d.corpus)),
        ...(sumBacksAFee ? [] : reads.source()),
      ];
    },
    async merchantDomains(ctx) {
      // Links only to hosts the merchant really owns: the platform subdomain, and the custom domain once it is VERIFIED (a pending claim is not theirs yet).
      const row = await (
        await storeDb(ctx.storeId)
      ).store.findUnique({
        where: { id: ctx.storeId },
        select: { slug: true, domain: true, domainStatus: true },
      });
      return [
        ...(row?.slug ? [storeHost(row.slug)] : []),
        ...(row?.domain && row.domainStatus === 'active' ? [row.domain] : []),
      ];
    },
    controls: ctx => storeControls(ctx.storeId, d.controls),
    quota: storeQuota(storage, d.quota),
    async checkRefs(ctx, refs) {
      const check = d.checkRef ?? refExists;
      const missing: RefCheck[] = [];
      for (const r of refs) if (!(await check(ctx.storeId, r).catch(() => false))) missing.push(r);
      return { missing };
    },
    handoff: storeHandoff(),
    secureScreen: kind => SECURE[kind] ?? null,
    // Every engine model call goes through the guard (explicit reasoning effort + token floor + one changed retry on an empty reply): ai-guard.ts.
    ai: guardAssistantAi(
      d.ai ??
        (cfBindings()?.AI as unknown as AiBinding | undefined) ?? {
          run: async () => {
            throw new Error('no AI binding');
          },
        },
      undefined,
      undefined,
      d.locale,
      {
        // The screens a cited guide belongs to (the guide's own capability ids) and the screen of a tool this turn called.
        capsOfHelp: async ids => {
          const docs = (d.corpus ?? (await helpCorpus())).docs;
          // only screens the registry can open (a guide may list capabilities that have no screen of their own)
          return [
            ...new Set(ids.flatMap(id => docs.find(x => x.articleId === id)?.capabilityIds ?? [])),
          ].filter(c => registry.caps.get(c)?.appPaths.length);
        },
        capOfTool: name => tools.find(t => t.name === name)?.capabilityId,
        hiddenCaps: async () => (await notOpen()).caps,
        cancelOrder: ids => cancellableOrder(d.storeId, ids),
        onCancelChip: d.onCancelChip,
        finish,
        stepsOf: async (id, inputs, locale) => {
          const doc = (d.corpus ?? (await helpCorpus())).docs.find(
            x => x.articleId === id && x.locale === locale
          );
          const steps = doc && guideSteps(doc.chunks.join('\n\n'));
          if (!steps) return null;
          const out = await finish(plainAnswer(steps), inputs, locale, false);
          return out.damaged ? null : out.text;
        },
        onFallback: d.onFallback,
      },
      d.meter,
      d.storeId
    ),
    models: resolveModels(),
    storage,
  };
  return adapter;
}
