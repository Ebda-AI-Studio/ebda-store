/**
 * What a CSV file holds, said in the merchant's words: products, and the sizes (variant rows) under
 * them. The upload line used to count every row as a product, so 7 products with 15 sizes read
 * "22 products ready". Platform files link a size to its product with `parentSku`; a Shopify
 * export repeats the product's handle on every size row.
 */
export interface CsvCounts {
  products: number;
  variants: number;
}

/** Records of a CSV text (quotes and doubled quotes honoured); blank lines are dropped. */
function records(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const body = text.replace(/^﻿/, '');
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quoted) {
      if (c === '"' && body[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && body[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some(f => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some(f => f.trim() !== '')) rows.push(row);
  return rows;
}

export function countCsv(text: string): CsvCounts {
  const [head, ...rows] = records(text);
  if (!head) return { products: 0, variants: 0 };
  const names = head.map(h => h.trim().toLowerCase());
  const at = (name: string) => names.indexOf(name);
  const cell = (r: string[], i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');

  const parent = at('parentsku');
  if (parent >= 0) {
    const variants = rows.filter(r => cell(r, parent) !== '').length;
    return { products: rows.length - variants, variants };
  }
  const handle = at('handle');
  if (handle >= 0) {
    const option = at('option1 value');
    const handles = new Set(rows.map(r => cell(r, handle)).filter(Boolean));
    const variants = rows.filter(r => {
      const v = cell(r, option);
      return v !== '' && v.toLowerCase() !== 'default title';
    }).length;
    return { products: handles.size, variants };
  }
  return { products: rows.length, variants: 0 };
}
