/**
 * AI "create a page" (register row 511). The model proposes a NEW custom (CMS) page as structured data, never markup: a slug, a title in
 * each language and a short list of text blocks. Pure: this module only validates and vets; the service that calls the model and the route
 * that saves the page live in apps/api. The merchant reviews the proposal; applying it saves an UNPUBLISHED draft and never overwrites.
 */
import { z } from 'zod/v3';
import { PAGE_SLUG_REGEX, isProtectedPageSlug } from '../page-slugs';

const AI_PAGE_MAX_BLOCKS = 14;

/** Words only: no angle brackets (nothing the model writes can carry markup). */
const words = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(t => !/[<>]/.test(t), 'no markup');
/** A button goes to a page of the store itself, never to another site. */
const internalPath = z
  .string()
  .max(200)
  .regex(/^\/(?!\/)[A-Za-z0-9\-_/.]*$/);

const aiPageBlockSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('heading'),
      level: z.union([z.literal(2), z.literal(3)]),
      text: words(120),
    })
    .strict(),
  z.object({ type: z.literal('paragraph'), text: words(900) }).strict(),
  z.object({ type: z.literal('bullets'), items: z.array(words(200)).min(1).max(8) }).strict(),
  z.object({ type: z.literal('numbered'), items: z.array(words(200)).min(1).max(8) }).strict(),
  z.object({ type: z.literal('button'), label: words(60), url: internalPath }).strict(),
]);
type AiPageBlock = z.infer<typeof aiPageBlockSchema>;

export const aiPageDraftSchema = z
  .object({
    slug: z.string().trim().min(1).max(64),
    titleEn: words(120),
    titleAr: words(120),
    blocksEn: z.array(aiPageBlockSchema).min(1).max(AI_PAGE_MAX_BLOCKS),
    blocksAr: z.array(aiPageBlockSchema).min(1).max(AI_PAGE_MAX_BLOCKS),
    summaryEn: z.string().max(300),
    summaryAr: z.string().max(300),
  })
  .strict();
export type AiPageDraft = z.infer<typeof aiPageDraftSchema>;

export interface VettedAiPage {
  slug: string;
  /** the model's slug was taken or reserved, so this one was picked instead */
  slugChanged: boolean;
  title: string;
  titleAr: string;
  contentBlocks: AiPageBlock[];
  contentBlocksAr: AiPageBlock[];
  /** always false: the merchant publishes */
  isPublished: false;
}

type VetResult =
  | { ok: true; page: VettedAiPage }
  | { ok: false; code: 'BAD_SLUG' | 'NO_FREE_SLUG' };

/** Lower-case, Arabic letters kept, anything else becomes one dash; trimmed to the slug rule. */
function pageSlugify(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9؀-ۿ]+/g, '-')
    .replace(/^-|-$/g, '') // runs are already one dash, so one is all there can be at each end
    .slice(0, 56)
    .replace(/-$/, '');
}

/**
 * Vet a draft that already passed `aiPageDraftSchema` against THIS store's existing page slugs (read through the store's own scope by the
 * caller): never an existing slug, never a standard page's. A taken slug gets `-2` .. `-9`; none free = NO_FREE_SLUG.
 */
export function vetAiPageDraft(draft: AiPageDraft, existingSlugs: ReadonlySet<string>): VetResult {
  const want = pageSlugify(draft.slug);
  if (!want || !PAGE_SLUG_REGEX.test(want)) return { ok: false, code: 'BAD_SLUG' };
  const free = (s: string) =>
    PAGE_SLUG_REGEX.test(s) && !isProtectedPageSlug(s) && !existingSlugs.has(s);
  let slug = want;
  if (!free(slug)) {
    slug = '';
    for (let n = 2; n <= 9; n++) {
      const cand = `${want}-${n}`;
      if (free(cand)) {
        slug = cand;
        break;
      }
    }
    if (!slug) return { ok: false, code: 'NO_FREE_SLUG' };
  }
  return {
    ok: true,
    page: {
      slug,
      slugChanged: slug !== draft.slug,
      title: draft.titleEn,
      titleAr: draft.titleAr,
      contentBlocks: draft.blocksEn,
      contentBlocksAr: draft.blocksAr,
      isPublished: false,
    },
  };
}
