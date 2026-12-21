import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { createVitest } from 'vitest/node';

it('keeps Stryker Vitest test workers in forked processes despite the adapter override', async () => {
  const runner = await createVitest('test', {
    config: resolve(__dirname, '../../vitest.stryker.config.ts'),
    pool: 'threads',
    maxWorkers: 1,
    watch: false,
  });

  try {
    // Stryker uses this API override. Without the hook the resolved project stays on threads.
    expect(runner.projects.map(({ config }) => config.pool)).toEqual(['forks']);
  } finally {
    await runner.close();
  }
});
