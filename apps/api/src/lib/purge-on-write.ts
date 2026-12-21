import type { NextFunction, Request, Response } from 'express';
import { revalidateStorefront } from './revalidate-storefront';

/**
 * Router-level hook: after a SUCCESSFUL write (POST/PUT/PATCH/DELETE answered < 400) on a path whose first parameter is the store id,
 * drop the storefront's cached pages for that store (`layout:<storeId>` tag). Used where a merchant setting is part of what a
 * cached storefront page shows but the write had no purge of its own (register row 3517 a/c: FAQ and how-to texts, delivery prices).
 * Reads and failed writes purge nothing. Fire-and-forget like every purge: it never touches the response.
 */
export function purgeStorefrontAfterWrite(param: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    // read now: `req.params` is rewritten as the request moves on to the next route
    const storeId = req.params?.[param];
    if (storeId && req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      res.on('finish', () => {
        if (res.statusCode < 400) revalidateStorefront({ tags: [`layout:${storeId}`] });
      });
    }
    next();
  };
}
