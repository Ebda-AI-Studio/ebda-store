/**
 * Row 401 (3D-SHRINK-FIRST-1222): a model is made smaller in the merchant's browser, the merchant's own file is kept,
 * and readers that cannot decode the small copy are given the original.
 */
import { describe, it, expect } from 'vitest';
import { Document, WebIO } from '@gltf-transform/core';
import { validateGlb } from '@ebda/shared';
import { shrinkGlb } from '../../apps/admin/src/lib/shrink-glb';
import { toPublicModel3d } from '../../apps/api/src/services/product-model.service';
import { productJsonLd } from '../../apps/web/src/lib/structured-data';
import { sampleGlb } from '../helpers/glb-fixtures';

/** One triangle with a material named `Gold` and a large (fake) PNG on it. */
async function texturedGlb(): Promise<Uint8Array> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const position = doc
    .createAccessor()
    .setType('VEC3')
    .setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]))
    .setBuffer(buffer);
  const texture = doc.createTexture('t').setMimeType('image/png').setImage(new Uint8Array(40_000));
  const material = doc.createMaterial('Gold').setBaseColorTexture(texture);
  const prim = doc.createPrimitive().setAttribute('POSITION', position).setMaterial(material);
  doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
  return new WebIO().writeBinary(doc);
}

const smaller = async () => new Uint8Array(1_000);

describe('shrinkGlb', () => {
  it('writes a smaller valid file with WebP textures and the same material names', async () => {
    const input = await texturedGlb();
    const out = await shrinkGlb(input, smaller);
    expect(out).not.toBeNull();
    expect(out!.byteLength).toBeLessThan(input.byteLength);
    const check = validateGlb(out!);
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.materials.map(m => m.name)).toEqual(['Gold']);
    expect(check.stats.extensionsUsed).toContain('EXT_texture_webp');
  });

  it('leaves the file alone when the saving is small', async () => {
    expect(await shrinkGlb(sampleGlb(), async () => null)).toBeNull();
  });

  it('leaves the file alone when it uses an extension it would drop', async () => {
    expect(await shrinkGlb(sampleGlb({ extensionsUsed: ['VENDOR_unknown'] }), smaller)).toBeNull();
  });
});

describe('the kept original', () => {
  const row = {
    modelUrl: 'https://media.test/small.glb',
    usdzUrl: null,
    posterUrl: null,
    altText: null,
    altTextAr: null,
    arEnabled: true,
    bindings: [],
    stats: { originalUrl: 'https://media.test/original.glb' },
  };

  it('is offered to Scene Viewer and crawlers', () => {
    expect(toPublicModel3d(row as never)?.arModelUrl).toBe('https://media.test/original.glb');
    const ld = productJsonLd(
      {
        name: 'Ring',
        slug: 'ring',
        price: 10,
        model3d: toPublicModel3d(row as never),
      } as never,
      { name: 'Shop', slug: 'shop', currency: 'EGP' } as never
    );
    expect(JSON.stringify(ld)).toContain('https://media.test/original.glb');
    expect(JSON.stringify(ld)).not.toContain('https://media.test/small.glb');
  });
});
