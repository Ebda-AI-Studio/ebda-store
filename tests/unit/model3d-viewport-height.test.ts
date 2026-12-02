/**
 * The 3D viewer must have a real height wherever the PDP opens it (2026-12-01: on the Dahab PDP, tapping "View in 3D" gave a 460x0 canvas).
 * The viewer fills its parent, so a host whose height comes from its content collapses it. This renders the REAL markup of the viewer
 * (@ebda/ui/model3d, server render: its root box and the canvas host, no WebGL) inside the REAL host chain of the Dahab slot
 * (`relative mt-4` > Model3dViewport), compiles the real Tailwind classes, lays it out in Chromium at 390 and 1280 px and measures the
 * viewer box. The control case (same viewer, no viewport box) must measure 0, so the test can see the defect it guards.
 * Skipped only when Chromium is not installed on the machine (the CI jobs that install browsers run it).
 */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import { describe, expect, it } from 'vitest';
import ProductModelViewer from '@ebda/ui/model3d';
import { Model3dViewport } from '../../apps/web/src/components/Model3dViewport';

const viewer = () =>
  createElement(ProductModelViewer, {
    src: 'https://cdn.test/m.glb',
    alt: 'Ring',
    labels: { loading: 'Loading', error: 'Error', hint: 'Hint', ar: 'AR' },
  });
const slot = (child: unknown) =>
  createElement('div', { className: 'relative mt-4', 'data-part': 'model3d-slot' }, child as never);

const framed = renderToStaticMarkup(slot(createElement(Model3dViewport, null, viewer())));
const bare = renderToStaticMarkup(slot(viewer()));

async function css(html: string): Promise<string> {
  const out = await postcss([
    tailwindcss({ content: [{ raw: html, extension: 'html' }], corePlugins: { preflight: true } }),
  ]).process('@tailwind base; @tailwind utilities;', { from: undefined });
  return out.css;
}

type Browser = { newPage(o: object): Promise<any>; close(): Promise<void> };
async function launch(): Promise<Browser | null> {
  try {
    const { chromium } = await import('playwright');
    return await chromium.launch();
  } catch {
    return null;
  }
}
const browser = await launch();

async function measure(html: string, width: number) {
  const page = await browser!.newPage({ viewport: { width, height: 900 } });
  try {
    await page.setContent(
      `<!doctype html><style>:root{--radius:12px}body{margin:0;padding:0 16px}${await css(html)}</style><main>${html}</main>`
    );
    return await page.evaluate(() => {
      const root = document.querySelector(
        '[data-part="model3d-slot"] div[class*="h-full"]'
      ) as HTMLElement;
      const r = root.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    });
  } finally {
    await page.close();
  }
}

describe.skipIf(!browser)('3D viewer rendered height (real layout, real classes)', () => {
  for (const width of [390, 1280]) {
    it(`the Dahab slot gives the viewer a non-zero height at ${width}px`, async () => {
      const m = await measure(framed, width);
      expect(m.w).toBeGreaterThan(200);
      expect(m.h).toBeGreaterThan(200);
    });
  }
  it('the PDP really opens the Dahab viewer inside Model3dViewport (the host is wired, not just the component)', () => {
    const src = readFileSync(
      new URL('../../apps/web/src/app/products/[slug]/ProductDetailClient.tsx', import.meta.url),
      'utf8'
    );
    const slotAt = src.indexOf('data-part="model3d-slot"');
    const block = src.slice(
      slotAt,
      src.indexOf('</div>', src.indexOf('aria-hidden="true" className="h-14"'))
    );
    expect(slotAt).toBeGreaterThan(0);
    expect(block).toMatch(/<Model3dViewport>[\s\S]*<ProductModel3dPanel[\s\S]*<\/Model3dViewport>/);
  });
  it('control: the same viewer in the bare slot (no Model3dViewport) measures 0 px, the defect', async () => {
    expect((await measure(bare, 390)).h).toBe(0);
  });
});
