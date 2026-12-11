// Next exports one 404.html only. Workers Static Assets (not_found_handling: "404-page") serves the NEAREST 404.html above a
// missing address, so the English page has to sit at out/en/404.html. Moved, not copied: the page has no address of its own.
import { renameSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const en = fileURLToPath(new URL('../out/en/', import.meta.url));
renameSync(`${en}not-found-page/index.html`, `${en}404.html`);
rmSync(`${en}not-found-page`, { recursive: true, force: true });
