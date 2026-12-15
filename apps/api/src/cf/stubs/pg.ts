// `pg` and `@prisma/adapter-pg` on Workers. The Worker has no Postgres (NEON-ZERO N-17): worker.ts binds a client that refuses every
// call by name (`createPostgresRemovedClient`), so nothing here is ever constructed. packages/database still names these classes
// (`class TextFallbackClient extends pg.Client`), so they must exist; building one throws instead of opening a socket.
// Design note docs/design/api-bundle-prisma-engine-out.md.
import { unavailable } from './_unavailable';

const WHY = 'POSTGRES_REMOVED, use the StoreDO / D1';

export class Client {
  constructor() {
    unavailable('pg', WHY);
  }
}

export class Pool {
  constructor() {
    unavailable('pg', WHY);
  }
}

export class PrismaPg {
  constructor() {
    unavailable('@prisma/adapter-pg', WHY);
  }
}

export default { Client, Pool };
