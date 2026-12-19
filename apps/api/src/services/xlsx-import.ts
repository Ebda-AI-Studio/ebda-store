import { loadExcelJS } from '../lib/lazy-modules';
import { AppError } from '../middleware/error-handler';

import { parsePriceCell } from './price-cell';

/** COST-LIMITS-1216: most product rows one xlsx import reads (same figure as the product export ceiling). */
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const XLSX_IMPORT_MAX_ROWS = 10_000;
/** Highest row number and widest row an import sheet may have (the check reads the widest row of the sheet, not only the header): far beyond any product sheet. */
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const XLSX_IMPORT_MAX_ROW_SPAN = 50_000;
// pq-allow(unused-export): asserted by the cost-ceiling unit tests
export const XLSX_IMPORT_MAX_COLUMNS = 200;
/**
 * Convert an XLSX buffer into the platform's CSV import format.
 *
 * The sheet's header row is matched against the platform's canonical
 * product columns (English names like `name`, `price`) AND a set of
 * common Arabic synonyms seen in real merchant exports. Columns we
 * can't map are dropped; unmapped "origin", "weight" and similar
 * metadata get folded into the description field instead of lost.
 *
 * Rules:
 *  - Prices in the sheet are human currency (e.g. 250.5 = 250.50 EGP);
 *    `parsePriceCell` converts to piastres (strict: max 2 decimals, a 3-decimal
 *    value is ambiguous). A bad price fails ITS row via an `_error` cell.
 *  - Sequential `#N` style identifiers become `${skuPrefix}-${N}`.
 *  - Arabic columns keep their text (we don't transliterate).
 */
export async function xlsxBufferToImportCsv(
  buffer: Buffer,
  options: {
    skuPrefix?: string;
    defaultInventory?: number;
    defaultStatus?: 'draft' | 'active' | 'archived';
    trackInventory?: boolean;
  } = {}
): Promise<string> {
  const {
    skuPrefix = 'ITEM',
    defaultInventory = 100,
    defaultStatus = 'active',
    trackInventory = false,
  } = options;

  const workbook = new (await loadExcelJS()).Workbook();
  try {
    // exceljs' load signature expects ArrayBuffer-backed data; copy the
    // buffer's view to be explicit so TS is happy across node/undici Buffer types.
    const ab = buffer.buffer.slice(
      buffer.byteOffset,
      buffer.byteOffset + buffer.byteLength
    ) as ArrayBuffer;
    await workbook.xlsx.load(ab);
  } catch {
    throw new AppError(400, 'INVALID_XLSX', 'Could not parse the uploaded file as XLSX.');
  }

  const sheet = workbook.worksheets[0];
  if (!sheet) {
    throw new AppError(400, 'EMPTY_XLSX', 'The uploaded file has no sheets.');
  }

  // A product sheet is a few thousand rows by a few dozen columns: a row span or header width far beyond that is refused BEFORE anything walks it
  // (the walk below visits only rows that exist, but the row numbers themselves are bounded here too). Checked in this order: the row span is a
  // cheap property of the loaded sheet; the width is only read once the span is known to be sane.
  const tooLarge = (): AppError =>
    new AppError(
      413,
      'XLSX_SHEET_TOO_LARGE',
      `The sheet is larger than a product list needs (more than ${XLSX_IMPORT_MAX_ROW_SPAN} rows from the top, or a row wider than ${XLSX_IMPORT_MAX_COLUMNS} columns). Remove the empty area and import again.`,
      {
        rowSpan: XLSX_IMPORT_MAX_ROW_SPAN,
        columns: XLSX_IMPORT_MAX_COLUMNS,
        messageEn: `The sheet is larger than a product list needs (more than ${XLSX_IMPORT_MAX_ROW_SPAN} rows from the top, or a row wider than ${XLSX_IMPORT_MAX_COLUMNS} columns). Remove the empty area and import again.`,
        messageAr: `الشيت أكبر من اللي قايمة المنتجات محتاجاه (أكتر من ${XLSX_IMPORT_MAX_ROW_SPAN} صف من فوق، أو صف أعرض من ${XLSX_IMPORT_MAX_COLUMNS} عمود). امسح المنطقة الفاضية وارفع الملف تاني.`,
      }
    );
  if (sheet.rowCount > XLSX_IMPORT_MAX_ROW_SPAN) throw tooLarge();
  if (sheet.columnCount > XLSX_IMPORT_MAX_COLUMNS) throw tooLarge();

  // Find the header row — first row that contains at least two non-empty cells.
  let headerRowNum = 0;
  let headerCells: string[] = [];
  for (let r = 1; r <= Math.min(sheet.rowCount, 20); r++) {
    const row = sheet.getRow(r);
    const cells: string[] = [];
    row.eachCell({ includeEmpty: true }, cell => {
      cells.push(cellText(cell.value));
    });
    const nonEmpty = cells.filter(c => c.trim()).length;
    if (nonEmpty >= 2) {
      headerRowNum = r;
      headerCells = cells.map(c => c.trim());
      break;
    }
  }

  if (!headerRowNum) {
    throw new AppError(400, 'NO_HEADER', 'Could not locate a header row in the sheet.');
  }

  const columnMap = headerCells.map(mapHeader);

  // Collect data rows.
  const outRows: ProductRowOut[] = [];
  let dataRows = 0;
  // Only rows that exist are visited (never `getRow` over a range: that creates every row it touches); `r` is the sheet's own row number.
  sheet.eachRow({ includeEmpty: false }, (row, r) => {
    if (r <= headerRowNum) return;
    const values: string[] = headerCells.map((_, i) => cellText(row.getCell(i + 1).value));
    // Skip completely empty rows.
    if (values.every(v => !v.trim())) return;
    // COST-LIMITS-1216: a file past the row ceiling is REFUSED whole (never half-imported): 10 MB of tiny rows is otherwise 100k+ rows of CPU.
    if (++dataRows > XLSX_IMPORT_MAX_ROWS)
      throw new AppError(
        413,
        'XLSX_TOO_MANY_ROWS',
        `The file has more than ${XLSX_IMPORT_MAX_ROWS} product rows. Split it into files of at most ${XLSX_IMPORT_MAX_ROWS} rows and import them one by one.`,
        {
          limit: XLSX_IMPORT_MAX_ROWS,
          messageEn: `The file has more than ${XLSX_IMPORT_MAX_ROWS} product rows. Split it into files of at most ${XLSX_IMPORT_MAX_ROWS} rows and import them one by one.`,
          messageAr: `الملف فيه أكتر من ${XLSX_IMPORT_MAX_ROWS} صف منتجات. قسّمه لملفات كل واحد لحد ${XLSX_IMPORT_MAX_ROWS} صف واستورد كل ملف لوحده.`,
        }
      );

    const rowOut = rowToProduct(
      values,
      columnMap,
      {
        skuPrefix,
        defaultInventory,
        defaultStatus,
        trackInventory,
      },
      r
    );
    if (rowOut) outRows.push(rowOut);
  });

  if (outRows.length === 0) {
    throw new AppError(400, 'NO_ROWS', 'The sheet has a header but no importable data rows.');
  }

  return buildCsv(outRows);
}

// ---------------------------------------------------------------------------
// Header synonyms — any unfamiliar Arabic/English variant we want to support.
// ---------------------------------------------------------------------------

type CanonicalKey =
  | 'name'
  | 'nameAr'
  | 'slug'
  | 'description'
  | 'descriptionAr'
  | 'price'
  | 'compareAtPrice'
  | 'costPrice'
  | 'sku'
  | 'barcode'
  | 'inventory'
  | 'lowStockThreshold'
  | 'trackInventory'
  | 'weight'
  | 'status'
  | 'featured'
  | 'isNew'
  | 'categories'
  | 'tags'
  | 'images'
  | 'metaTitle'
  | 'metaTitleAr'
  | 'metaDescription'
  | 'metaDescriptionAr'
  | 'searchTerms'
  // Variant columns (OSOSS-style). A row carrying a parentSku is a variant.
  | 'parentSku'
  | 'option1Name'
  | 'option1Value'
  | 'option2Name'
  | 'option2Value'
  | 'option3Name'
  | 'option3Value'
  // Pseudo-keys that don't map 1:1 — we fold these into description.
  | '_sequenceNumber'
  | '_origin'
  | '_weightText'
  | '_unmapped'
  // Import-time meta columns written by this converter (read by BulkService).
  | 'sourceRow'
  | '_error';

const HEADER_ALIASES: Record<string, CanonicalKey> = {
  // English canonical
  name: 'name',
  namear: 'nameAr',
  'name ar': 'nameAr',
  'arabic name': 'nameAr',
  slug: 'slug',
  description: 'description',
  descriptionar: 'descriptionAr',
  'description ar': 'descriptionAr',
  price: 'price',
  // Headers written by our own XLSX export (round-trip).
  'price (egp)': 'price',
  'compare at price (egp)': 'compareAtPrice',
  'cost price (egp)': 'costPrice',
  'name (ar)': 'nameAr',
  'description (ar)': 'descriptionAr',
  'meta title (ar)': 'metaTitleAr',
  'meta description (ar)': 'metaDescriptionAr',
  'search words': 'searchTerms',
  'كلمات البحث': 'searchTerms',
  compareatprice: 'compareAtPrice',
  'compare at price': 'compareAtPrice',
  costprice: 'costPrice',
  'cost price': 'costPrice',
  sku: 'sku',
  barcode: 'barcode',
  inventory: 'inventory',
  stock: 'inventory',
  lowstockthreshold: 'lowStockThreshold',
  'low stock threshold': 'lowStockThreshold',
  trackinventory: 'trackInventory',
  'track inventory': 'trackInventory',
  weight: 'weight',
  status: 'status',
  featured: 'featured',
  isnew: 'isNew',
  'is new': 'isNew',
  categories: 'categories',
  category: 'categories',
  group: 'categories',
  tags: 'tags',
  images: 'images',
  image: 'images',
  metatitle: 'metaTitle',
  'meta title': 'metaTitle',
  metatitlear: 'metaTitleAr',
  metadescription: 'metaDescription',
  'meta description': 'metaDescription',
  metadescriptionar: 'metaDescriptionAr',
  searchterms: 'searchTerms',
  'search terms': 'searchTerms',

  // Variant columns (English + OSOSS export header)
  parentsku: 'parentSku',
  'parent sku': 'parentSku',
  parent_sku: 'parentSku',
  option1name: 'option1Name',
  'option1 name': 'option1Name',
  option1value: 'option1Value',
  'option1 value': 'option1Value',
  option2name: 'option2Name',
  'option2 name': 'option2Name',
  option2value: 'option2Value',
  'option2 value': 'option2Value',
  option3name: 'option3Name',
  'option3 name': 'option3Name',
  option3value: 'option3Value',
  'option3 value': 'option3Value',

  // Arabic synonyms (trimmed + lowercased)
  الصنف: 'nameAr',
  'الصنف عربي': 'nameAr',
  الاسم: 'nameAr',
  'الاسم عربي': 'nameAr',
  'اسم المنتج': 'nameAr',
  'الصنف e': 'name',
  'الاسم e': 'name',
  'الاسم بالانجليزية': 'name',
  'اسم المنتج بالانجليزية': 'name',
  الوصف: 'description',
  'الوصف عربي': 'descriptionAr',
  السعر: 'price',
  سعر: 'price',
  'السعر الوحدة': 'price',
  'سعر الوحدة': 'price',
  التكلفة: 'costPrice',
  'سعر التكلفة': 'costPrice',
  الباركود: 'barcode',
  المخزون: 'inventory',
  الكمية: 'inventory',
  مجموعة: 'categories',
  المجموعة: 'categories',
  الفئة: 'categories',
  القسم: 'categories',
  الوسوم: 'tags',
  الصور: 'images',
  الحالة: 'status',
  الرقم: '_sequenceNumber',
  رقم: '_sequenceNumber',
  المنشأ: '_origin',
  'بلد المنشأ': '_origin',
  الوزن: '_weightText',
  'الصنف الأب': 'parentSku',
  'المنتج الأب': 'parentSku',
};

function normaliseHeader(h: string): string {
  return h
    .normalize('NFKC')
    .replace(/[‏‎]/g, '') // strip RTL/LTR marks
    .trim()
    .toLowerCase();
}

function mapHeader(header: string): CanonicalKey {
  const key = normaliseHeader(header);
  if (!key) return '_unmapped';
  return HEADER_ALIASES[key] || '_unmapped';
}

// ---------------------------------------------------------------------------
// Row assembly
// ---------------------------------------------------------------------------

type ProductRowOut = Record<CanonicalKey, string>;

function rowToProduct(
  values: string[],
  columnMap: CanonicalKey[],
  options: {
    skuPrefix: string;
    defaultInventory: number;
    defaultStatus: 'draft' | 'active' | 'archived';
    trackInventory: boolean;
  },
  sheetRow: number
): ProductRowOut | null {
  const raw: Partial<Record<CanonicalKey, string>> = {};
  columnMap.forEach((key, i) => {
    const v = values[i]?.toString().trim();
    if (!v) return;
    // If the same key appears more than once, keep the first non-empty.
    if (!raw[key]) raw[key] = v;
  });

  // A row needs at least a name of some kind to be importable — EXCEPT variant
  // rows (identified by parentSku), which inherit their name from the parent.
  if (!raw.name && !raw.nameAr && !raw.parentSku) return null;

  const out: Partial<ProductRowOut> = { ...raw };

  // Price — human currency (250.50) to piastres (25050). STRICT: more than
  // 2 decimals, a 3-decimal (ambiguous) value or junk is never rounded or
  // guessed — the row is failed via `_error` (bilingual-friendly PRICE_* code)
  // and reported against its sheet row number. Only base rows require a price;
  // a variant row (parentSku) may inherit the parent's.
  const priceErrors: string[] = [];
  for (const key of ['price', 'compareAtPrice', 'costPrice'] as const) {
    const r = parsePriceCell(raw[key], {
      label: key,
      required: key === 'price' && !raw.parentSku,
    });
    if (!r.ok) priceErrors.push(r.message);
    else if (r.minor !== null) out[key] = String(r.minor);
  }
  if (priceErrors.length > 0) out._error = priceErrors.join('; ');
  out.sourceRow = String(sheetRow);

  // SKU — prefer explicit SKU column, otherwise derive from #N sequence.
  if (!out.sku && raw._sequenceNumber) {
    const numMatch = raw._sequenceNumber.match(/\d+/);
    if (numMatch) {
      out.sku = `${options.skuPrefix}-${numMatch[0].padStart(3, '0')}`;
    }
  }

  // Fold origin + weight text into description so the data isn't lost.
  const descExtras: string[] = [];
  if (raw._origin) descExtras.push(`المنشأ: ${raw._origin}`);
  if (raw._weightText) descExtras.push(`الوزن: ${raw._weightText}`);
  if (descExtras.length > 0) {
    const prefix = descExtras.join(' • ');
    out.descriptionAr = out.descriptionAr ? `${prefix}\n${out.descriptionAr}` : prefix;
  }

  // Defaults.
  if (!out.inventory) out.inventory = String(options.defaultInventory);
  if (!out.status) out.status = options.defaultStatus;
  if (out.trackInventory === undefined) out.trackInventory = String(options.trackInventory);

  // Trim whitespace from Arabic text that often has trailing/leading spaces.
  if (out.nameAr) out.nameAr = out.nameAr.trim();
  if (out.name) out.name = out.name.trim();
  if (out.categories) out.categories = out.categories.trim();

  return fillMissing(out);
}

function fillMissing(partial: Partial<ProductRowOut>): ProductRowOut {
  const full = {} as ProductRowOut;
  for (const key of CSV_COLUMNS) {
    full[key] = partial[key] ?? '';
  }
  return full;
}

// ---------------------------------------------------------------------------
// CSV serialisation — matches BulkService.getImportTemplate's header order.
// ---------------------------------------------------------------------------

const CSV_COLUMNS: CanonicalKey[] = [
  'name',
  'nameAr',
  'slug',
  'description',
  'descriptionAr',
  'price',
  'compareAtPrice',
  'costPrice',
  'sku',
  'barcode',
  'inventory',
  'lowStockThreshold',
  'trackInventory',
  'weight',
  'status',
  'featured',
  'isNew',
  'categories',
  'tags',
  'images',
  'metaTitle',
  'metaTitleAr',
  'metaDescription',
  'metaDescriptionAr',
  'searchTerms',
  'parentSku',
  'option1Name',
  'option1Value',
  'option2Name',
  'option2Value',
  'option3Name',
  'option3Value',
  'sourceRow',
  '_error',
];

function buildCsv(rows: ProductRowOut[]): string {
  const header = CSV_COLUMNS.join(',');
  const body = rows.map(row => CSV_COLUMNS.map(col => csvEscape(row[col] ?? '')).join(','));
  return [header, ...body].join('\n');
}

function csvEscape(value: string): string {
  if (value === '') return '';
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

// ---------------------------------------------------------------------------
// Cell → string coercion
// ---------------------------------------------------------------------------

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value instanceof Date) return value.toISOString();
  // exceljs rich text: { richText: [{ text }] }
  if (typeof value === 'object' && value !== null) {
    const v = value as { richText?: { text: string }[]; result?: unknown; text?: string };
    if (Array.isArray(v.richText)) return v.richText.map(r => r.text || '').join('');
    if (v.result !== undefined) return cellText(v.result);
    if (typeof v.text === 'string') return v.text;
  }
  return String(value);
}
