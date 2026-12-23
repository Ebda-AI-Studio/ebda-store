/**
 * Register row 511: AI "create a page". `proposeBuilderPage` asks the model for a NEW custom page and vets it against THIS store's own
 * page slugs (read through the store's scope): never an existing slug, never a standard page's. Nothing is saved here; the merchant
 * reviews the proposal and saves it through `POST /stores/:storeId/pages` (create-only, unpublished).
 */
import { vetAiPageDraft, type VettedAiPage } from '@ebda/shared';
import { storeDb } from '../lib/repo-factory';
import { AIService } from './ai.service';
import { PagesService } from './pages.service';
import type { ServiceResult } from './page-builder.service';

interface BuilderPageProposal extends VettedAiPage {
  summaryEn: string;
  summaryAr: string;
}

export async function proposeBuilderPage(args: {
  storeId: string;
  instruction: string;
  locale?: 'ar' | 'en';
}): Promise<ServiceResult<BuilderPageProposal>> {
  const store = await (
    await storeDb(args.storeId)
  ).store.findUnique({ where: { id: args.storeId }, select: { name: true, nameAr: true } });
  if (!store) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Store not found' };
  const existing = new Set((await PagesService.list(args.storeId)).map(p => p.slug));
  const { draft } = await AIService.proposePageDraft({
    storeId: args.storeId,
    instruction: args.instruction,
    store: { name: store.name, nameAr: store.nameAr ?? null },
    existingSlugs: [...existing],
    locale: args.locale ?? 'ar',
  });
  const vetted = vetAiPageDraft(draft, existing);
  if (!vetted.ok)
    return {
      ok: false,
      status: 422,
      code: 'AI_PAGE_INVALID',
      message:
        'The proposed page could not be given a free address. Try again with a clearer request.',
    };
  return {
    ok: true,
    value: { ...vetted.page, summaryEn: draft.summaryEn, summaryAr: draft.summaryAr },
  };
}
