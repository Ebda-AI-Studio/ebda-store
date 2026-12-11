import { describe, expect, it } from 'vitest';
import { countCsv } from './csvCounts';

describe('what an import file holds', () => {
  it('7 products with 15 sizes is 7 products and 15 sizes, not 22 products', () => {
    const lines = ['sku,name,price,parentSku'];
    for (let p = 1; p <= 7; p++) lines.push(`P${p},"Shirt, ${p}",250,`);
    for (let v = 1; v <= 15; v++) lines.push(`P${(v % 7) + 1}-S${v},,250,P${(v % 7) + 1}`);
    expect(countCsv(lines.join('\r\n') + '\r\n')).toEqual({ products: 7, variants: 15 });
  });
  it('a Shopify export repeats the handle on every size row', () => {
    const csv = [
      'Handle,Title,Option1 Name,Option1 Value,Variant Price',
      'shirt,Shirt,Size,S,250',
      'shirt,,Size,M,250',
      'shirt,,Size,L,250',
      'mug,Mug,Title,Default Title,90',
    ].join('\n');
    expect(countCsv(csv)).toEqual({ products: 2, variants: 3 });
  });
  it('a plain file with no sizes counts its rows, and an empty file counts nothing', () => {
    expect(countCsv('sku,name,price\nA,One,5\nB,Two,6\n')).toEqual({ products: 2, variants: 0 });
    expect(countCsv('')).toEqual({ products: 0, variants: 0 });
    expect(countCsv('sku,name,price\n')).toEqual({ products: 0, variants: 0 });
  });
});
