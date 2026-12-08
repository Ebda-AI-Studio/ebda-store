// @vitest-environment jsdom
/** A missing small photo shows the original, never a broken image: next/image, a plain <img srcset>, and the Dahab <picture>. */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import loader, { IMAGE_FALLBACK_SCRIPT, variantFor } from './image-loader';

const M = 'https://media.ebda.app/stores/a/';
const set = (src: string) => [480, 960].map(w => `${variantFor(src, w)} ${w}w`).join(', ');
const onError = vi.fn();

// exactly as the browser runs it from the head: once, before any photo
beforeAll(() => {
  const s = document.createElement('script');
  s.textContent = IMAGE_FALLBACK_SCRIPT;
  new Function(s.textContent)();
});
beforeEach(() => {
  onError.mockReset();
  document.body.innerHTML = '';
});

function photo(html: string): HTMLImageElement {
  document.body.innerHTML = html;
  const img = document.querySelector('img') as HTMLImageElement;
  img.addEventListener('error', onError);
  return img;
}
const fail = (img: HTMLImageElement) => img.dispatchEvent(new Event('error'));

it('next/image: src and srcset are both small versions, the original comes back with its own extension', () => {
  for (const name of ['x.png', 'y.JPG', 'z.webp', 'q.jpeg?v=2']) {
    const img = photo(
      `<img src="${loader({ src: M + name, width: 1600 })}" srcset="${set(M + name)}">`
    );
    fail(img);
    expect(img.getAttribute('src')).toBe(M + name);
    expect(img.hasAttribute('srcset')).toBe(false);
  }
  expect(onError).not.toHaveBeenCalled();
});

it('a plain <img> whose src is already the original only loses the small versions', () => {
  const img = photo(`<img src="${M}x.png" srcset="${set(`${M}x.png`)}">`);
  fail(img);
  expect(img.getAttribute('src')).toBe(`${M}x.png`);
  expect(img.hasAttribute('srcset')).toBe(false);
});

it('a <picture> keeps its phone photo: the source goes back to its own original', () => {
  const img = photo(
    `<picture><source srcset="${set(`${M}phone.jpg`)}"><img src="${M}wide.png" srcset="${set(`${M}wide.png`)}"></picture>`
  );
  fail(img);
  expect(document.querySelector('source')?.getAttribute('srcset')).toBe(`${M}phone.jpg`);
  expect(img.getAttribute('src')).toBe(`${M}wide.png`);
});

it('when the original fails too, the component hears it once and nothing is retried', () => {
  const img = photo(`<img src="${loader({ src: `${M}x.png`, width: 480 })}">`);
  fail(img);
  fail(img);
  expect(onError).toHaveBeenCalledTimes(1);
  expect(img.getAttribute('src')).toBe(`${M}x.png`);
});

it('the layout puts it in the head, with the nonce, only when small photos are on', () => {
  const layout = readFileSync('apps/web/src/app/layout.tsx', 'utf8');
  expect(layout.replace(/\s+/g, ' ')).toContain(
    "{process.env.NEXT_PUBLIC_IMAGE_VARIANTS === '1' && ( <script nonce={nonce} dangerouslySetInnerHTML={{ __html: IMAGE_FALLBACK_SCRIPT }} /> )}"
  );
  expect(layout.indexOf('__html: IMAGE_FALLBACK_SCRIPT')).toBeLessThan(layout.indexOf('</head>'));
});
