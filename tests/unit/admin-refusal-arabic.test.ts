// ADMIN-ARABIC-366-1222: a refusal with no Arabic reaches an Arabic merchant as "the request did not go through". This reads
// every refusal in the API source and fails when one that would read that way has no sentence of its own.
//
// Judged: AppError and res.status(n).json refusals whose status the admin has no category sentence for (400 and the like).
// Left out by path: the shopper storefront and machine callers, which never pass through the admin's reader.
import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  codeForStatus,
  ERROR_AR,
  NAMES_THE_CLASH,
  resolveErrorMessage,
} from '../../apps/admin/src/lib/error-messages';
import { refusalArabic, REFUSAL_AR } from '../../apps/admin/src/lib/refusal-ar';
import KNOWN from './admin-refusal-unread.json';

const src = join(__dirname, '../../apps/api/src');
const SHOPPER =
  /lib\/address-book|routes\/(public|cart|wishlist|address|campaign-public|demo-home|newsletter|sms-consent|recommendation)|customer-auth|services\/cart|agent-checkout|whatsapp-optin/;
const MACHINE = /webhook|\/mcp|^mcp\/|smart-layer\/tools|routes\/internal-|store-do-spike/;

const SLUG = [
  'SLUG_TOO_SHORT',
  'SLUG_TOO_LONG',
  'SLUG_INVALID_CHARS',
  'SLUG_INVALID_HYPHEN',
  'SLUG_RESERVED',
  'SLUG_PROTECTED',
];
/** Sites whose code is computed: the codes each can send. A new computed site must be listed here. */
const COMPUTED: Record<string, string[]> = {
  'services/order.service.ts|first.code': [
    'COUPON_NOT_STARTED',
    'COUPON_EXPIRED',
    'COUPON_LIMIT_REACHED',
    'MIN_ORDER_NOT_MET',
    'COUPON_NOT_ELIGIBLE',
    'COUPON_NEEDS_CONTACT',
  ],
  // row 3837: the buyer's own text on a manual order
  'services/order.service.ts|text.error': ['PERSONALISATION_REQUIRED', 'PERSONALISATION_TOO_LONG'],
  'services/trust-requests.service.ts|check.code': SLUG,
  'routes/store.routes.ts|code': SLUG,
  'lib/store-slug.ts|result.code': SLUG,
  'routes/upload.routes.ts|err.code': ['LIMIT_UNEXPECTED_FILE', 'LIMIT_FILE_COUNT'],
};
/** Sites that send no code, so no sentence can be chosen for them: one refusal, on a screen that shows its own text. */
const CODELESS = ['routes/inventory.routes.ts|Missing barcode query parameter'];

interface Site {
  file: string;
  status: number;
  code: string;
  literalCode: boolean;
  message: string;
  arabic: boolean;
}

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory()
      ? files(join(dir, e.name))
      : /\.ts$/.test(e.name) && !/\.test\./.test(e.name)
        ? [join(dir, e.name)]
        : []
  );

/** One line per place the scan cannot read: `file | code | the expression it cannot read`. */
const unread = { status: [] as string[], details: [] as string[] };
const place = (file: string, code: ts.Node | undefined, expression: ts.Node, sf: ts.SourceFile) =>
  `${file} | ${code?.getText(sf) ?? ''} | ${expression.getText(sf)}`.replace(/\s+/g, ' ');

function refusals(): Site[] {
  const out: Site[] = [];
  for (const path of files(src)) {
    const file = relative(src, path);
    const sf = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    const constants = new Map<string, string>();
    const collect = (n: ts.Node) => {
      if (ts.isVariableDeclaration(n) && n.initializer && ts.isStringLiteralLike(n.initializer))
        constants.set(n.name.getText(sf), n.initializer.text);
      ts.forEachChild(n, collect);
    };
    collect(sf);
    const literal = (n: ts.Node | undefined): string | null => {
      if (!n) return null;
      if (ts.isStringLiteralLike(n)) return n.text;
      return ts.isIdentifier(n) ? (constants.get(n.text) ?? null) : null;
    };
    /** The message as written, every computed part as `{}`. */
    const shape = (n: ts.Node | undefined): string => {
      const text = literal(n);
      if (text !== null) return text;
      if (n && ts.isTemplateExpression(n))
        return n.head.text + n.templateSpans.map(s => `{}${s.literal.text}`).join('');
      if (n && ts.isBinaryExpression(n) && literal(n.left) !== null) return `${literal(n.left)}{}`;
      return '{}';
    };
    const add = (
      status: ts.Node | undefined,
      code: ts.Node | undefined,
      message: ts.Node | undefined,
      details: ts.Node | undefined
    ) => {
      const admin = !SHOPPER.test(file) && !MACHINE.test(file);
      if (!status || !ts.isNumericLiteral(status)) {
        if (status && admin) unread.status.push(place(file, code, status, sf));
        return;
      }
      if (admin && details && !ts.isObjectLiteralExpression(details))
        unread.details.push(place(file, code, details, sf));
      const written = `${message?.getText(sf) ?? ''} ${details?.getText(sf) ?? ''}`;
      const text = literal(code);
      out.push({
        file,
        status: Number(status.text),
        code: text ?? code?.getText(sf) ?? '',
        literalCode: text !== null,
        message: shape(message),
        // its own Arabic, or details only the running code can tell
        arabic:
          /[\u0600-\u06FF]|messageAr|uploadContentError/.test(written) ||
          (!!details && !ts.isObjectLiteralExpression(details)),
      });
    };
    const prop = (o: ts.Node | undefined, name: string): ts.Expression | undefined =>
      o && ts.isObjectLiteralExpression(o)
        ? (
            o.properties.find(p => p.name?.getText(sf) === name) as
              | ts.PropertyAssignment
              | undefined
          )?.initializer
        : undefined;
    const visit = (n: ts.Node) => {
      if (ts.isNewExpression(n) && /AppError$/.test(n.expression.getText(sf))) {
        const [status, code, message, details] = n.arguments ?? [];
        add(status, code, message, details);
      }
      if (
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        n.expression.name.text === 'json' &&
        ts.isCallExpression(n.expression.expression) &&
        /\.status$/.test(n.expression.expression.expression.getText(sf))
      ) {
        const error = prop(n.arguments[0], 'error');
        if (error)
          add(
            n.expression.expression.arguments[0],
            prop(error, 'code'),
            prop(error, 'message') ?? error,
            prop(error, 'details')
          );
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return out;
}

/** Read once: each call also fills `unread`. */
const all = refusals();
const judged = all.filter(
  s =>
    s.status >= 400 &&
    s.status < 500 &&
    !codeForStatus(s.status) &&
    !s.arabic &&
    !(s.literalCode && ERROR_AR[s.code]) &&
    !SHOPPER.test(s.file) &&
    !MACHINE.test(s.file)
);
/** `{}` filled with something, to ask the reader for this message. */
const sample = (message: string) => message.split('{}').join('7');

describe('every admin refusal has Arabic', () => {
  it('reads the API’s refusals at all', () => {
    expect(judged.length).toBeGreaterThan(250);
  });

  it('a code written at the site has a sentence for this message', () => {
    const missing = judged
      .filter(s => s.literalCode && !refusalArabic(s.code, sample(s.message)))
      .map(s => `${s.file}: ${s.code} "${s.message}"`);
    expect(missing).toEqual([]);
  });

  // Row 4278: the reader shows these 409s' own sentence, so each needs one. DUPLICATE_VALUE's message is computed and is
  // asked wording by wording in apps/admin/src/lib/__tests__/refusal-names.test.ts.
  it('a 409 that names a clash has a sentence for this message', () => {
    const clashes = all.filter(
      s =>
        s.status === 409 &&
        s.literalCode &&
        NAMES_THE_CLASH.test(s.code) &&
        s.code !== 'DUPLICATE_VALUE' &&
        !s.arabic &&
        !ERROR_AR[s.code] &&
        !SHOPPER.test(s.file) &&
        !MACHINE.test(s.file)
    );
    expect(clashes.length).toBeGreaterThan(5);
    const missing = clashes
      .filter(s => !refusalArabic(s.code, sample(s.message)))
      .map(s => `${s.file}: ${s.code} "${s.message}"`);
    expect(missing).toEqual([]);
  });

  it('a code with one sentence says one thing; a second meaning needs its own sentence', () => {
    const said = new Map<string, Set<string>>();
    for (const s of judged.filter(x => x.literalCode && typeof REFUSAL_AR[x.code] === 'string'))
      said.set(s.code, (said.get(s.code) ?? new Set()).add(s.message));
    const several = [...said].filter(([, m]) => m.size > 1).map(([c, m]) => `${c}: ${[...m]}`);
    expect(several).toEqual([]);
  });

  it('a computed code is listed, and every code it can send has a sentence', () => {
    const unlisted = judged
      .filter(s => !s.literalCode)
      .filter(s => !COMPUTED[`${s.file}|${s.code}`] && !CODELESS.includes(`${s.file}|${s.message}`))
      .map(s => `${s.file}|${s.code || s.message}`);
    expect(unlisted).toEqual([]);
    const silent = Object.values(COMPUTED)
      .flat()
      .filter(code => !REFUSAL_AR[code] && !ERROR_AR[code]);
    expect(silent).toEqual([]);
  });
});

describe('the admin’s reader', () => {
  const read = (code: string, serverMessage: string, status: number, locale: 'ar' | 'en' = 'ar') =>
    resolveErrorMessage({ code, status, serverMessage, locale });

  it('shows the refusal’s own Arabic, with its numbers and names', () => {
    expect(read('PRINT', 'x', 400)).toBe(ERROR_AR.REQUEST_FAILED);
    expect(read('TOO_MANY_ORDERS', 'Print at most 50 orders at a time', 400)).toContain('50');
    const short = read('INSUFFICIENT_INVENTORY', 'Not enough inventory for فستان أحمر', 400);
    expect(short).toContain('«فستان أحمر»');
    expect(short).toContain('المخزون مش كفاية');
  });

  it('keeps a message the server already wrote in Arabic', () => {
    const own = 'الكوبون خلص.';
    expect(read('COUPON_EXPIRED', own, 400)).toBe(own);
    expect(read('bad_request', own, 400)).toBe(own);
  });

  it('leaves English readers and the status sentences as they were', () => {
    const english = 'Coupon has expired';
    expect(read('COUPON_EXPIRED', english, 400, 'en')).toBe(english);
    expect(read('COUPON_EXPIRED', english, 409)).toBe(ERROR_AR.CONFLICT);
  });
});

// The copy guards read ar.json only, so their patterns are applied here: egyptian-copy, admin-egyptian-register,
// admin-copy-ratchets (C-4) and latin digits.
describe('the sentences are Egyptian', () => {
  it('none uses formal Arabic, slang or Arabic-Indic digits', () => {
    const banned = [
      /الذين|اللذين|لا تحتاج|سيصل|ستحتاج|انقر|إذا |لماذا|كحد أقصى|يمكن |لن تُ|لم يُ|ضمن/,
      /تعذّر |تعذر |الرجاء |يرجى |حدث خطأ|لم يتم |ليس لديك|لا يمكن /,
      /يجب |سيؤدي|سيكون |قد تستغرق|لا يستطيع|ليتمكن|حتى يتمكن|أنجزت|أُنجز|بانتظار|هيتم /,
      /(^|[\s«"(])(تم |من فضلك|سيتم |سوف |قم بـ|قم ب|هل أنت متأكد|لقد )/,
      /نصل |سرڤر|رفرش|بايدك|براحتك|خلصانة|جايز|معذرتش|محفظناش|م ينفعش|تسطيك|مينفعش نرجع/,
      /[٠-٩۰-۹]/,
    ];
    const offenders = Object.values(REFUSAL_AR)
      .flatMap(v => (typeof v === 'string' ? [v] : Object.values(v)))
      .filter(v => banned.some(pattern => pattern.test(v)));
    expect(offenders).toEqual([]);
  });
});

// What the scan cannot judge: a status held in a variable, and details built at run time (they may or may not carry Arabic).
// ADMIN-ARABIC-366-1222: the known places are named, not counted. A total went red on whatever merged after any other PR added
// one; a name fails the PR that adds it, on its own checks. A removed place may stay listed until someone tidies it.
describe('what the scan cannot read', () => {
  const unlisted = (found: string[], known: string[]) => {
    const left = [...known];
    return found.filter(p => {
      const i = left.indexOf(p);
      if (i < 0) return true;
      left.splice(i, 1);
      return false;
    });
  };
  const hint =
    'write it so the scan can read it (a number for the status, an object for the details), or add this line to admin-refusal-unread.json';

  it('has no new status it cannot read', () => {
    expect(unlisted(unread.status, KNOWN.status), hint).toEqual([]);
  });

  it('has no new details it cannot read', () => {
    expect(unlisted(unread.details, KNOWN.details), hint).toEqual([]);
  });
});
