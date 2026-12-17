/**
 * P1 2026-12-16: "Upload and read receipt" on the subscription pay page returned ALL fields empty for two clean screenshots and said nothing.
 * The reader treated a Workers AI answer of `{ response: null }` (or an empty object) as a finished read with every field null; the job stored
 * it as `done`. Now an answer that is not an object is `AI_EMPTY`, a read that found nothing at all is `AI_EMPTY`, the log carries the answer's SHAPE
 * (keys, response type, token counts) and never a value, and a good read of a synthetic receipt still works.
 *
 * The image is synthetic (a valid 1x1 PNG built here): no real receipt and no personal data are in the repository.
 */
import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/lib/ai-quota', () => ({
  assertAiQuota: vi.fn(async () => ({ release: async () => undefined })),
}));
vi.mock('@api/services/ai.service', () => ({ recordUsage: vi.fn().mockResolvedValue(undefined) }));
const warn = vi.hoisted(() => vi.fn());
vi.mock('@api/lib/logger', () => ({
  default: { warn, error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import {
  describeAnswerShape,
  readInstapayReceipt,
  readReceiptForAutoConfirm,
  unwrapWorkersAiAnswer,
} from '@api/lib/ai/instapay-receipt-reader';
import { clearCfBindings, setCfBindings } from '@api/cf/bindings';

afterEach(() => {
  clearCfBindings();
  warn.mockClear();
});

/** A valid 1x1 grey PNG, built byte by byte: the "screenshot" the fake model is shown. */
function syntheticPng(): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.from([0, 128]))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const png = syntheticPng();

const GOOD = {
  amount: 750,
  reference: '600000000001',
  date: '2026-12-16',
  time: '09:30',
  looksEdited: false,
  confidence: 0.9,
};
const read = () => readInstapayReceipt({ storeId: 's1', image: png, mimeType: 'image/png' });
const model = (answer: unknown) =>
  setCfBindings({ AI: { run: vi.fn().mockResolvedValue(answer) } } as never);

describe('an empty answer is a failed read, never a finished one', () => {
  it('the fixture is a real PNG', () => {
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.length).toBeGreaterThan(40);
  });

  it.each([
    ['response: null', { response: null, usage: { prompt_tokens: 812, completion_tokens: 0 } }],
    ['response: empty string', { response: '' }],
    ['an empty object', {}],
    ['response: an array', { response: [] }],
    ['a chat completion with no content', { choices: [{ message: { content: null } }] }],
  ])(
    '%s -> AI_EMPTY (before the fix it came back as an extraction with every field null)',
    async (_l, answer) => {
      model(answer);
      await expect(read()).rejects.toMatchObject({
        code: expect.stringMatching(/^AI_(EMPTY|BAD_JSON)$/),
      });
    }
  );

  it('a well-formed answer with nothing in it is AI_EMPTY too, and is not cached', async () => {
    const run = vi.fn().mockResolvedValue({
      response: JSON.stringify({
        amount: null,
        reference: null,
        date: null,
        time: null,
        looksEdited: false,
        confidence: 0,
      }),
    });
    setCfBindings({ AI: { run } } as never);
    await expect(read()).rejects.toMatchObject({ code: 'AI_EMPTY' });
    await expect(read()).rejects.toMatchObject({ code: 'AI_EMPTY' });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('a good answer for the synthetic receipt still reads, in both wrappers', async () => {
    model({ response: JSON.stringify(GOOD) });
    const out = await read();
    expect(out).toMatchObject({
      amountMinor: 75_000,
      reference: '600000000001',
      transferDate: '2026-12-16',
    });
    expect(unwrapWorkersAiAnswer({ response: GOOD })).toMatchObject({ amount: 750 });
    expect(
      unwrapWorkersAiAnswer({ choices: [{ message: { content: JSON.stringify(GOOD) } }] })
    ).toMatchObject({ amount: 750 });
  });
});

describe('the shape is logged, the values are not', () => {
  it('describeAnswerShape names keys, the response type and token counts only', () => {
    const shape = describeAnswerShape({
      response: null,
      usage: { prompt_tokens: 812, completion_tokens: 300 },
      secret: 'x',
    });
    expect(shape).toMatchObject({ responseType: 'null', promptTokens: 812, completionTokens: 300 });
    expect(JSON.stringify(shape)).not.toContain('"x"');
  });

  it('AI_EMPTY carries the shape, so an output cut at max_tokens is told apart from a null response', async () => {
    model({ response: null, usage: { prompt_tokens: 812, completion_tokens: 500 } });
    const err = await read().catch(e => e);
    expect(err.code).toBe('AI_EMPTY');
    expect(err.shape).toMatchObject({ responseType: 'null', completionTokens: 500 });
  });

  it('the auto-confirm read still answers null on a failure, but now logs its code and shape (it used to swallow everything)', async () => {
    model({ response: null, usage: { prompt_tokens: 10, completion_tokens: 0 } });
    const out = await readReceiptForAutoConfirm(
      { bytes: new Uint8Array(png), mime: 'image/png' },
      { storeId: 's1' }
    );
    expect(out).toBeNull();
    // The reader's own warning, found by its code rather than by position: the call is metered now, and the meter's write
    // warns too when it cannot reach its store (no binding here), so counting the calls would assert the meter, not the reader.
    const fields = warn.mock.calls
      .map(c => c[0] as { code?: string } | undefined)
      .find(f => f?.code === 'AI_EMPTY');
    expect(fields).toMatchObject({
      storeId: 's1',
      code: 'AI_EMPTY',
      shape: { responseType: 'null' },
    });
  });
});
