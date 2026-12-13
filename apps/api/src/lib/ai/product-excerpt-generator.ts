/**
 * Shared product-excerpt generation core.
 *
 * Derives a short 1-2 sentence bilingual (EN + AR) summary from a product's
 * full `description` / `descriptionAr`. Used by the `bulk-ai-excerpt`
 * catalogue sweep. Follows the same plain GoogleGenerativeAI + parseAiJson
 * shape as `product-faq-generator.ts` so every bulk-AI generator reads the
 * same way.
 */
import { GeminiFailoverClient } from './gemini-keys';
import { parseAiJson } from './parse-ai-json';
import { rethrowAsAppError } from './gemini-errors';
import { recordUsage } from '../../services/ai.service';
import { EGYPTIAN_ARABIC_REGISTER } from './arabic-register';
import { TRUE_FACTS_RULE, NO_SHOP_FACTS, guardFields, sourceTextOf } from './true-facts';
import { assertAiQuota } from '../ai-quota';

export const EXCERPT_MAX_LENGTH = 300;

export interface GenerateProductExcerptInput {
  /** storeId for AI quota-usage attribution (AiUsage row). */
  storeId: string;
  storeName: string;
  product: {
    name: string;
    nameAr?: string | null;
    description?: string | null;
    descriptionAr?: string | null;
  };
}

export interface GeneratedProductExcerpt {
  excerpt: string;
  excerptAr: string;
}

export function buildExcerptPrompt(input: GenerateProductExcerptInput): string {
  const { storeName, product } = input;
  return `You write short product excerpts for an Egypt-based e-commerce store called ${storeName}.

Product: ${product.name}${product.nameAr ? ` / ${product.nameAr}` : ''}
Full description (EN): ${product.description ?? '(none)'}
Full description (AR): ${product.descriptionAr ?? '(none)'}

Write a 1-2 sentence short excerpt summarising this product — punchy, no fluff,
usable as a compact summary in search results and share cards. Provide it in
BOTH English and Arabic, even if only one full description was given (translate
as needed). Use only what the description says. ${TRUE_FACTS_RULE} ${EGYPTIAN_ARABIC_REGISTER}

Return ONLY valid JSON — no markdown, no explanation:
{ "excerpt": "English excerpt.", "excerptAr": "الملخص بالعربية." }`;
}

/**
 * Generate a bilingual 1-2 sentence excerpt for a single product via Gemini.
 * Throws on a missing API key (caller decides how to surface) and on an
 * unparseable model response.
 */
export async function generateProductExcerpt(
  input: GenerateProductExcerptInput,
  apiKey: string,
  modelName: string
): Promise<GeneratedProductExcerpt> {
  const genai = new GeminiFailoverClient(apiKey);
  const model = genai.getGenerativeModel({ model: modelName });

  const basePrompt = buildExcerptPrompt(input);
  const once = async (retryNote?: string): Promise<{ excerpt: string; excerptAr: string }> => {
    const prompt = retryNote ? `${basePrompt}\n\n${retryNote}` : basePrompt;
    let result;
    try {
      result = await model.generateContent(prompt);
    } catch (err) {
      rethrowAsAppError(err, 'AI excerpt generation failed');
    }

    const usage = result.response.usageMetadata;
    await recordUsage(
      input.storeId,
      'excerpt',
      usage?.promptTokenCount ?? 0,
      usage?.candidatesTokenCount ?? 0,
      false,
      { model: modelName }
    );

    const raw = result.response.text();

    const parsed = parseAiJson<Partial<GeneratedProductExcerpt>>(raw);
    if (!parsed || typeof parsed.excerpt !== 'string' || typeof parsed.excerptAr !== 'string') {
      throw new Error('AI returned unexpected format');
    }
    return { excerpt: parsed.excerpt, excerptAr: parsed.excerptAr };
  };
  // TRUE-FACTS-1: a claim outside the product's own words is retried once, then the field stays empty.
  const { fields } = await guardFields(
    once,
    {
      facts: NO_SHOP_FACTS,
      sourceText: sourceTextOf(
        input.storeName,
        input.product.name,
        input.product.nameAr,
        input.product.description,
        input.product.descriptionAr
      ),
    },
    {
      beforeRetry: async () => {
        await assertAiQuota({ storeId: input.storeId, reserve: false });
      },
    }
  );
  const parsed = fields;

  return {
    excerpt: parsed.excerpt.trim().slice(0, EXCERPT_MAX_LENGTH),
    excerptAr: parsed.excerptAr.trim().slice(0, EXCERPT_MAX_LENGTH),
  };
}
