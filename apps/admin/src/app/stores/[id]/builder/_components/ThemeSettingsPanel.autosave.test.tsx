// @vitest-environment jsdom
/**
 * Register 3751: a switch in Style > Effects (Snow) used to wait in the panel until Save to draft was
 * pressed, while the top bar already said «Draft saved», and leaving the tab dropped it. Every edit now
 * reaches the draft by itself: after a quiet moment, on leaving the control, and on closing the panel.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getLook } from '@ebda/shared';

vi.mock('../../../../../lib/api', () => ({
  apiPut: vi.fn(),
  apiPost: vi.fn(),
  apiGet: vi.fn(),
  apiFetch: vi.fn(),
  localizedApiMessage: (_c: unknown, m: string) => m,
}));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('@/i18n/useT', () => ({
  useT: () => Object.assign((key: string) => key, { has: () => true }),
}));

import { ThemeSettingsPanel } from './ThemeSettingsPanel';

/** The panel's quiet moment before a typed edit goes into the draft. */
const PENDING_APPLY_MS = 800;

afterEach(cleanup);

const mount = () => {
  const onSave = vi.fn(async (_patch: Record<string, unknown>) => true);
  const view = render(
    <ThemeSettingsPanel
      theme={undefined}
      storeTemplate="qamar"
      look={getLook('qamar.atelier')!}
      onSave={onSave}
    />
  );
  const select = () =>
    document.querySelector('[data-setting-id="builder.header-logo"] select') as HTMLSelectElement;
  const change = () => fireEvent.change(select(), { target: { value: 'centre' } });
  return { onSave, view, select, change };
};

describe('a theme edit reaches the draft without pressing Save (3751)', () => {
  it('a switch in Effects (Snow) applies at once', () => {
    const { onSave } = mount();
    fireEvent.change(screen.getByTestId('theme-search'), { target: { value: 'snow' } });
    fireEvent.click(screen.getAllByRole('switch')[0]!);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(Object.values(onSave.mock.calls[0]![0])).toContain(true);
  });

  it('after a quiet moment', async () => {
    const { onSave, change } = mount();
    change();
    expect(onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ headerLogoPlacement: 'centre' }), {
      timeout: PENDING_APPLY_MS + 2000,
    });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('says an edit is waiting until it is in the draft, so the top bar never reads «saved» over it', () => {
    const onPendingChange = vi.fn();
    render(
      <ThemeSettingsPanel
        theme={undefined}
        storeTemplate="qamar"
        look={getLook('qamar.atelier')!}
        onSave={async () => true}
        onPendingChange={onPendingChange}
      />
    );
    const select = document.querySelector('[data-setting-id="builder.header-logo"] select')!;
    fireEvent.change(select, { target: { value: 'centre' } });
    expect(onPendingChange).toHaveBeenLastCalledWith(true);
    fireEvent.blur(select);
    expect(onPendingChange).toHaveBeenLastCalledWith(false);
  });

  it('at once when focus leaves the control', () => {
    const { onSave, select, change } = mount();
    change();
    fireEvent.blur(select());
    expect(onSave).toHaveBeenCalledWith({ headerLogoPlacement: 'centre' });
  });

  it('when the panel is closed before the quiet moment', () => {
    const { onSave, view, change } = mount();
    change();
    view.unmount();
    expect(onSave).toHaveBeenCalledWith({ headerLogoPlacement: 'centre' });
  });

  it('closing an untouched panel writes nothing', () => {
    const { onSave, view } = mount();
    expect(screen.getByTestId('theme-settings')).toBeTruthy();
    view.unmount();
    expect(onSave).not.toHaveBeenCalled();
  });
});
