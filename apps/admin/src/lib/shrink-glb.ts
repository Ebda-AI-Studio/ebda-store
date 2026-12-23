/**
 * Makes a product's 3D model smaller IN THE BROWSER before upload (3D-SHRINK-FIRST-1222): meshopt geometry and WebP
 * textures. It costs nothing on the server. The merchant's file is uploaded next to the small copy and kept.
 *
 * It gives up (`null`, the file is uploaded as it is) rather than change the look: an extension it does not know would be
 * dropped on rewrite, finishes are bound to material and variant NAMES, and a saving under 10 % is not worth a second copy.
 * Loaded on demand by the 3D card only (the libraries are heavy).
 */
import { PropertyType, WebIO, type Texture } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP } from '@gltf-transform/extensions';
import { dedup, meshopt } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { validateGlb } from '@ebda/shared';

/** Re-encodes one image as WebP, or `null` when this browser cannot. */
type WebpEncoder = (
  image: Uint8Array,
  mimeType: string,
  lossless: boolean
) => Promise<Uint8Array | null>;

/**
 * WebP quality for pictures the shopper sees. Data maps (normal, roughness) ask for quality 1, lossless in Chromium; the
 * canvas still loses colour under fully transparent pixels, and other browsers were not checked.
 */
const COLOUR_QUALITY = 0.9;

const canvasWebp: WebpEncoder = async (image, mimeType, lossless) => {
  if (typeof OffscreenCanvas === 'undefined') return null;
  const bitmap = await createImageBitmap(new Blob([image as BlobPart], { type: mimeType }), {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  // quality 1 is lossless WebP in Chromium; a browser with no WebP encoder answers with another type
  const blob = await canvas.convertToBlob({
    type: 'image/webp',
    quality: lossless ? 1 : COLOUR_QUALITY,
  });
  return blob.type === 'image/webp' ? new Uint8Array(await blob.arrayBuffer()) : null;
};

const names = (g: { materials: Array<{ name: string }>; gltfVariants: string[] }) =>
  JSON.stringify([g.materials.map(m => m.name), g.gltfVariants]);

export async function shrinkGlb(
  bytes: Uint8Array,
  encode: WebpEncoder = canvasWebp
): Promise<Uint8Array | null> {
  try {
    const before = validateGlb(bytes);
    if (!before.ok) return null;
    const known = new Set(ALL_EXTENSIONS.map(e => e.EXTENSION_NAME));
    if (before.stats.extensionsUsed.some(name => !known.has(name))) return null;

    await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
    const io = new WebIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
      'meshopt.encoder': MeshoptEncoder,
      'meshopt.decoder': MeshoptDecoder,
    });
    const doc = await io.readBinary(bytes);
    // accessors and textures only: merging identical MATERIALS would drop a name a finish is bound to
    await doc.transform(
      dedup({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.TEXTURE] }),
      meshopt({ encoder: MeshoptEncoder, level: 'medium' })
    );

    const colour = new Set<Texture>();
    for (const material of doc.getRoot().listMaterials()) {
      for (const texture of [material.getBaseColorTexture(), material.getEmissiveTexture()])
        if (texture) colour.add(texture);
    }
    let converted = false;
    for (const texture of doc.getRoot().listTextures()) {
      const image = texture.getImage();
      const mimeType = texture.getMimeType();
      if (!image || (mimeType !== 'image/png' && mimeType !== 'image/jpeg')) continue;
      const webp = await encode(image, mimeType, !colour.has(texture));
      if (!webp || webp.byteLength >= image.byteLength) continue;
      texture.setImage(webp).setMimeType('image/webp');
      converted = true;
    }
    if (converted) doc.createExtension(EXTTextureWebP).setRequired(true);

    const out = await io.writeBinary(doc);
    const after = validateGlb(out);
    if (!after.ok || names(after) !== names(before)) return null;
    return out.byteLength < bytes.byteLength * 0.9 ? out : null;
  } catch {
    return null;
  }
}
