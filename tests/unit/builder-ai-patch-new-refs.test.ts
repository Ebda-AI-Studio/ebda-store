/**
 * Page-builder AI, same-request fill (register row 511, plan 2026-12-21-page-builder-ai-create-page.md): an op can name the section or
 * block that an EARLIER op of the same patch added, as "$n" (n = 1-based position of that add op). Before this the model could not know
 * the new id, so a new section was only ever added empty.
 */
import { describe, it, expect } from 'vitest';
import {
  aiPatchSchema,
  applyAiPatch,
  layoutToDefinition,
  resolveLayoutSettings,
  validateDefinitionSync,
  type AiPatchAllow,
  type AiPatchOp,
  type PageDefinition,
} from '@ebda/shared';
import { loadLayoutFixture } from '../fixtures/builder/homepage-data';

const base = (): PageDefinition =>
  layoutToDefinition(resolveLayoutSettings(loadLayoutFixture('default-flow'), 'qamar'));
const find = (d: PageDefinition, type: string) => d.sections.find(s => s.type === type)!;
const allow: AiPatchAllow = {
  productIds: new Set(['p-1']),
  categorySlugs: new Set(),
  imageUrls: new Set(['https://cdn.example/p-1.jpg']),
  linkPaths: new Set(['/products']),
};
const patch = (ops: unknown[]) =>
  aiPatchSchema.parse({ summaryEn: 'x', summaryAr: 'x', ops }).ops as AiPatchOp[];

describe('"$n" refers to what an earlier op of the patch added', () => {
  it('the schema accepts "$n" in id fields and still refuses other made-up ids', () => {
    expect(() => patch([{ op: 'setSectionHidden', id: '$1', hidden: true }])).not.toThrow();
    expect(() => patch([{ op: 'setSectionHidden', id: '$0', hidden: true }])).toThrow();
    expect(() => patch([{ op: 'setSectionHidden', id: '$100', hidden: true }])).toThrow();
    expect(() => patch([{ op: 'setSectionHidden', id: 'a b', hidden: true }])).toThrow();
  });

  it('fills a section added in the same patch', () => {
    const doc = base();
    const r = applyAiPatch(
      doc,
      patch([
        { op: 'addSection', sectionType: 'newsletter', presetIndex: 0 },
        { op: 'setSectionHidden', id: '$1', hidden: true },
      ])
    );
    expect(r.rejected).toEqual([]);
    const added = r.changes[0]!.id!;
    expect(r.doc.sections.find(s => s.id === added)?.hidden).toBe(true);
    expect(r.changes[1]!.id).toBe(added);
    expect(validateDefinitionSync(r.doc).errors).toEqual([]);
  });

  it('fills a block added in the same patch (block ref in blockId, its section by real id)', () => {
    const doc = base();
    const hero = find(doc, 'hero');
    const r = applyAiPatch(
      doc,
      patch([
        { op: 'addBlock', sectionId: hero.id, blockType: 'slide' },
        {
          op: 'setRef',
          sectionId: hero.id,
          blockId: '$1',
          key: 'link',
          kind: 'link',
          value: '/products',
        },
      ]),
      allow
    );
    expect(r.rejected).toEqual([]);
    const blockId = r.changes[0]!.blockId!;
    const block = r.doc.sections.find(s => s.id === hero.id)!.blocks!.find(b => b.id === blockId)!;
    expect(block.settings.link).toBe('/products');
  });

  it('a block ref also works when the section is a "$n" of an earlier addSection', () => {
    const doc = base();
    const r = applyAiPatch(
      doc,
      patch([
        { op: 'addSection', sectionType: 'steps', presetIndex: 0 },
        { op: 'addBlock', sectionId: '$1', blockType: 'step' },
      ])
    );
    expect(r.rejected).toEqual([]);
    expect(r.changes[1]!.id).toBe(r.changes[0]!.id);
  });

  it('a dangling ref is NOT_FOUND and never guessed: rejected op, later add, non-add, or its own position', () => {
    const doc = base();
    const r = applyAiPatch(
      doc,
      patch([
        { op: 'setSectionHidden', id: '$2', hidden: true }, // refers to a LATER op
        { op: 'addSection', sectionType: 'nonexistent-type', presetIndex: 0 }, // rejected
        { op: 'setSectionHidden', id: '$2', hidden: true }, // op 2 was rejected
        { op: 'setSectionHidden', id: find(doc, 'hero').id, hidden: true },
        { op: 'setSectionHidden', id: '$4', hidden: true }, // op 4 is not an add
      ])
    );
    expect(r.rejected.map(x => [x.index, x.reason])).toEqual([
      [0, 'NOT_FOUND'],
      [1, expect.any(String)],
      [2, 'NOT_FOUND'],
      [4, 'NOT_FOUND'],
    ]);
  });

  it('a ref to a block add is not a section ref (and the reverse)', () => {
    const doc = base();
    const hero = find(doc, 'hero');
    const r = applyAiPatch(
      doc,
      patch([
        { op: 'addBlock', sectionId: hero.id, blockType: 'slide' },
        { op: 'setSectionHidden', id: '$1', hidden: true },
      ])
    );
    // an addBlock's `id` change is the owning section, so "$1" in an id field names that section: it is the section the block went into
    expect(r.rejected).toEqual([]);
    expect(r.doc.sections.find(s => s.id === hero.id)?.hidden).toBe(true);
  });

  it('the merchant\'s own words in an EXISTING section stay protected next to a new "$n" op', () => {
    const doc = base();
    const withSteps = applyAiPatch(
      doc,
      patch([{ op: 'addSection', sectionType: 'steps', presetIndex: 0 }])
    );
    const stepsId = withSteps.changes[0]!.id!;
    const mine = {
      ...withSteps.doc,
      sections: withSteps.doc.sections.map(s =>
        s.id === stepsId ? { ...s, settings: { ...s.settings, heading: 'My own words' } } : s
      ),
    };
    const r = applyAiPatch(
      mine,
      patch([
        { op: 'addSection', sectionType: 'newsletter', presetIndex: 0 },
        { op: 'setSectionSetting', id: stepsId, key: 'heading', value: 'AI words' },
      ])
    );
    expect(r.rejected.map(x => x.reason)).toContain('OVERWRITE_PROTECTED');
  });

  it('patches without any "$n" behave exactly as before', () => {
    const doc = base();
    const hero = find(doc, 'hero');
    const r = applyAiPatch(doc, patch([{ op: 'setSectionHidden', id: hero.id, hidden: true }]));
    expect(r.rejected).toEqual([]);
    expect(r.doc.sections.find(s => s.id === hero.id)?.hidden).toBe(true);
  });
});
