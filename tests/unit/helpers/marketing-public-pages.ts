import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const APP = path.resolve(__dirname, '../../../apps/marketing/src/app');
const walk = (d: string): string[] =>
  readdirSync(d).flatMap(f => {
    const p = path.join(d, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

/**
 * The ONE route file that is not a public page: the source of the English 404. The build moves it to out/en/404.html, so it has no
 * address, no canonical and no place in the sitemap (marketing-404.test.tsx holds it to that). Never add a real page here.
 */
export const NOT_FOUND_ROUTE = '(en)/en/not-found-page/page.tsx';

/** Every route file of the marketing app, from the directory. */
export const routeFiles = () => walk(APP).filter(f => /[\\/]page\.tsx$/.test(f));

/** Every public page: all route files except the English 404. */
export const publicPageFiles = () => {
  const notFound = path.join(APP, NOT_FOUND_ROUTE);
  return routeFiles().filter(f => f !== notFound);
};
