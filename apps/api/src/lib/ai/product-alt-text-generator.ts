/**
 * Shared product-image alt-text generation core (Gemini Vision).
 *
 * Fetches the image bytes, checks Gemini accepts the type (`geminiInlineImage`, shared with
 * `ai.service.ts`; no rasterizing since sharp cannot run on workerd), then asks Gemini for a
 * concise, descriptive, SEO+a11y-friendly alt string.
 *
 * Used by the `bulk-ai-image-alt` Inngest sweep. No per-image button exists
 * yet, but keeping this as a standalone module (rather than inline in the
 * Inngest function) matches the FAQ/category/excerpt/tags pattern and
 * leaves room for one later.
 */
import { GeminiFailoverClient } from './gemini-keys';
import { geminiInlineImage } from './gemini-image';
import { safeFetchImage } from '../safe-fetch';
import { rethrowAsAppError } from './gemini-errors';
import { recordUsage } from '../../services/ai.service';
import { NO_SHOP_FACTS, AiTextWithheld, guardFields, sourceTextOf } from './true-facts';
import { assertAiQuota } from '../ai-quota';

export const ALT_TEXT_MAX_LENGTH = 160;

export interface GenerateProductAltTextInput {
  /** storeId for AI quota-usage attribution (AiUsage row). */
  storeId: string;
  imageUrl: string;
  product: {
    name: string;
    nameAr?: string | null;
  };
}

/**
 * Fetch the image, then generate a concise alt string (<=160 chars) via Gemini Vision.
 * Throws on fetch failure, an image type Gemini cannot read (GIF/SVG), or a missing/empty
 * model response — the caller (bulk sweep)
 * maps these to a per-image failure entry.
 */
export async function generateProductAltText(
  input: GenerateProductAltTextInput,
  apiKey: string,
  modelName: string
): Promise<string> {
  const { imageUrl, product } = input;

  let imgFetch: Response;
  try {
    // SSRF guard: imageUrl is merchant-controlled — block private/loopback/
    // metadata targets before fetching server-side.
    imgFetch = await safeFetchImage(imageUrl);
  } catch {
    throw new Error('AI_IMAGE_FETCH_FAILED: could not reach the image URL');
  }
  if (!imgFetch.ok) {
    throw new Error(`AI_IMAGE_FETCH_FAILED: HTTP ${imgFetch.status}`);
  }

  const arrayBuf = await imgFetch.arrayBuffer();
  const rawMime = (imgFetch.headers.get('content-type') ?? 'image/jpeg')
    .split(';')[0]
    .trim()
    .toLowerCase();

  // Throws GeminiImageUnsupported for GIF/SVG: the sweep records it as this image's failure.
  const { data: base64, mimeType } = geminiInlineImage(Buffer.from(arrayBuf), rawMime);

  const prompt = `Write ONE concise, descriptive alt-text string for this e-commerce product image.

Product: ${product.name}${product.nameAr ? ` / ${product.nameAr}` : ''}

Rules:
- Describe what is visibly shown (color, shape, angle, setting) — don't just repeat the product name. Never name a material, quality grade, audience or origin that the product name does not give; a picture cannot show it.
- Optimise for SEO and screen-reader accessibility.
- Maximum ${ALT_TEXT_MAX_LENGTH} characters.
- Output ONLY the alt-text string — no quotes, no markdown, no explanation, no trailing period requirement.`;

  const genai = new GeminiFailoverClient(apiKey);
  const model = genai.getGenerativeModel({ model: modelName });

  const once = async (retryNote?: string): Promise<{ alt: string }> => {
    let result;
    try {
      result = await model.generateContent([
        { inlineData: { mimeType, data: base64 } },
        retryNote ? `${prompt}\n\n${retryNote}` : prompt,
      ]);
    } catch (err) {
      rethrowAsAppError(err, 'AI alt-text generation failed');
    }

    const usage = result.response.usageMetadata;
    await recordUsage(
      input.storeId,
      'image-alt',
      usage?.promptTokenCount ?? 0,
      usage?.candidatesTokenCount ?? 0,
      false,
      { model: modelName }
    );

    const raw = result.response.text().trim();
    return { alt: raw.replace(/^["']|["']$/g, '').trim() };
  };
  // TRUE-FACTS-1: a picture cannot show a material, grade or audience: a claim outside the product name is retried
  // once, then the alt text is not stored (the image keeps no alt text; the product name stands in on the page).
  const { fields, dropped } = await guardFields(
    once,
    {
      facts: NO_SHOP_FACTS,
      sourceText: sourceTextOf(product.name, product.nameAr),
    },
    {
      beforeRetry: async () => {
        await assertAiQuota({ storeId: input.storeId, reserve: false });
      },
    }
  );
  const alt = fields.alt;

  // A claim the guard withheld is a skip for the caller, not a failure to retry.
  if (!alt && dropped.alt) throw new AiTextWithheld();
  if (!alt) {
    throw new Error('AI returned an empty alt-text response');
  }

  return alt.slice(0, ALT_TEXT_MAX_LENGTH);
}
