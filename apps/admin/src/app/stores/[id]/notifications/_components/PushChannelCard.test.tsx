// @vitest-environment jsdom
/**
 * The notifications page shows ONE push block: the shopper opt-in switch is inside the push channel card, and the
 * page no longer renders it as a second block above.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));
vi.mock('./usePushStatus', () => ({ usePushStatus: () => ({ available: true, subscribers: 0 }) }));
vi.mock('./WebPushToggleCard', () => ({
  WebPushToggleCard: () => <div data-testid="webpush" />,
}));

import { PushChannelCard } from './PushChannelCard';

afterEach(() => cleanup());

describe('one push block', () => {
  it('shows the shopper opt-in switch inside the push channel card', () => {
    render(
      <PushChannelCard
        storeId="s1"
        config={{ enabled: true } as never}
        saving={false}
        testing={false}
        testStatus={'idle' as never}
        onConfigChange={() => {}}
        onSave={() => {}}
        onTest={() => {}}
      />
    );
    expect(screen.getAllByTestId('webpush')).toHaveLength(1);
  });

  it('the page does not render the opt-in switch as a second block', () => {
    const page = readFileSync(resolve(__dirname, '../page.tsx'), 'utf8');
    expect(page).not.toMatch(/<WebPushToggleCard/);
  });
});
