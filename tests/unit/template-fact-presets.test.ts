import { describe, it, expect } from 'vitest';
import {
  DEFAULT_FACT_PRESETS,
  TEMPLATE_FAMILIES,
  factPresetsForTemplate,
} from '../../packages/shared/src/builder/template-families';

const ar = (id: string) => TEMPLATE_FAMILIES.find(f => f.id === id)!.factPresets.map(p => p.keyAr);
const en = (id: string) => TEMPLATE_FAMILIES.find(f => f.id === id)!.factPresets.map(p => p.key);

describe('factPresets per template family (B7.3, Ruling DESIGN-LEAD-5)', () => {
  it('every family declares four presets, each named in both languages', () => {
    for (const f of TEMPLATE_FAMILIES) {
      expect(f.factPresets).toHaveLength(4);
      for (const p of f.factPresets) {
        expect(p.key.trim()).not.toBe('');
        expect(p.keyAr.trim()).not.toBe('');
      }
    }
  });

  it('matches the briefed rows for each family, in order', () => {
    expect(ar('qamar')).toEqual([
      'الخامة',
      'المقاس اللي لابساه الموديل',
      'طريقة الغسيل',
      'بلد الصنع',
    ]);
    expect(ar('dahab')).toEqual(['العيار', 'الوزن بالجرام', 'نوع الحجر', 'المقاس']);
    expect(ar('jasmine')).toEqual(['المكوّنات', 'الحجم', 'نوع البشرة', 'مدة الصلاحية بعد الفتح']);
    expect(ar('lamma')).toEqual([
      'المكوّنات',
      'الوزن أو عدد القطع',
      'مسببات الحساسية',
      'بيتحفظ إزاي',
    ]);
    expect(ar('souq')).toEqual(['الماركة', 'الموديل', 'الضمان', 'اللي في العلبة']);
    expect(en('dahab')).toEqual(['Karat', 'Weight in grams', 'Stone', 'Size']);
    expect(en('souq')).toEqual(['Brand', 'Model', 'Warranty', 'In the box']);
  });

  it('a Dahab store sees العيار and الوزن first', () => {
    const { primary } = factPresetsForTemplate('dahab');
    expect(primary.slice(0, 2).map(p => p.keyAr)).toEqual(['العيار', 'الوزن بالجرام']);
    expect(primary.slice(0, 2).map(p => p.key)).toEqual(['Karat', 'Weight in grams']);
  });

  it("offers the other families' presets as the rest, without repeating the active family's", () => {
    const { primary, rest } = factPresetsForTemplate('qamar');
    const own = new Set(primary.map(p => p.key.toLowerCase()));
    expect(rest.some(p => own.has(p.key.toLowerCase()))).toBe(false);
    expect(rest.map(p => p.keyAr)).toContain('العيار');
    const keys = rest.map(p => p.key.toLowerCase());
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("a store with no template family gets today's six presets and no extra menu", () => {
    for (const t of [undefined, null, '', 'not-a-family']) {
      const r = factPresetsForTemplate(t);
      expect(r.primary).toBe(DEFAULT_FACT_PRESETS);
      expect(r.rest).toEqual([]);
    }
    expect(DEFAULT_FACT_PRESETS.map(p => p.key)).toEqual([
      'Fabric',
      'Care',
      'Model wears',
      'Origin',
      'Karat',
      'Ingredients',
    ]);
  });
});
