/**
 * The size of a merchant's push message, counted the way the push services count it.
 *
 * A push service accepts at most 4096 bytes AFTER encryption (RFC 8291 + RFC 8188: 86 bytes header, 16 bytes tag, 1 byte
 * delimiter), so the text we build may be 3993 bytes. An Arabic letter is 2 bytes, and the Arabic copy is in the message
 * twice (as the default text and under `i18n.ar`). Letters on the screen therefore say little: count the built message.
 *
 * The form, the API and the assistant all use THIS builder, so none of them can accept what another refuses.
 */
export const PUSH_MAX_PAYLOAD_BYTES = 4096 - 86 - 16 - 1;

export interface PushBroadcastInput {
  titleEn: string;
  titleAr: string;
  bodyEn: string;
  bodyAr: string;
  url?: string;
}

/** What the storefront worker receives: Arabic by default, both languages under `data.i18n`. */
export function pushBroadcastMessage(input: PushBroadcastInput) {
  return {
    title: input.titleAr,
    body: input.bodyAr,
    data: {
      url: input.url,
      i18n: {
        en: { title: input.titleEn, body: input.bodyEn },
        ar: { title: input.titleAr, body: input.bodyAr },
      },
    },
  };
}

export function pushPayloadBytes(message: unknown): number {
  return new TextEncoder().encode(JSON.stringify(message)).length;
}

export function pushBroadcastTooLong(input: PushBroadcastInput): boolean {
  return pushPayloadBytes(pushBroadcastMessage(input)) > PUSH_MAX_PAYLOAD_BYTES;
}
