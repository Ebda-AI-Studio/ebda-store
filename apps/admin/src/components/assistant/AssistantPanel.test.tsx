// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import axe from 'axe-core';

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn() }));
vi.mock('../../lib/api', () => api);
vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'ar' };
});
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    onClick,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    onClick?: () => void;
  }) => (
    <a href={href} onClick={onClick} {...rest}>
      {children}
    </a>
  ),
}));

import { AssistantDock } from './AssistantDock';
import { AssistantPanel } from './AssistantPanel';
import { hrefForPath, safeHref } from '../../lib/assistant';

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  sessionStorage.clear();
});

const reply = (over: Record<string, unknown> = {}) => ({
  data: {
    status: 'answered',
    previews: [],
    turnId: 't1',
    segments: [
      { kind: 'text', text: 'افتح صفحة الدومين. ' },
      {
        kind: 'cap',
        capabilityId: 'store.domain',
        label: 'الدومين',
        appPath: '/stores/[id]/domain',
      },
    ],
    ...over,
  },
});
const mount = (extra: { onClose?: () => void; onUnavailable?: () => void } = {}) =>
  render(
    <AssistantPanel
      storeId="s1"
      userId="u1"
      onClose={extra.onClose ?? (() => undefined)}
      onUnavailable={extra.onUnavailable ?? (() => undefined)}
    />
  );
const ask = (text = 'ازاي أربط دومين؟') => {
  fireEvent.change(screen.getByLabelText('placeholder'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'send' }));
};

describe('AssistantPanel (Store admin)', () => {
  it('a question sent before the history arrives stays on screen, after the history, once', async () => {
    let arrive!: () => void;
    const late = new Promise<void>(done => (arrive = done));
    api.apiGet.mockImplementation(async (url: string) => {
      if (!url.includes('/conversations/')) return { data: { items: [], now: 0 } };
      await late;
      return { data: { items: [{ id: 'h1', role: 'merchant', text: 'سؤال قديم', at: 1 }] } };
    });
    api.apiPost.mockResolvedValue(reply());
    mount();
    ask();
    expect(screen.getByText('ازاي أربط دومين؟')).toBeTruthy();
    await act(async () => arrive());
    await screen.findByRole('link', { name: /showMe/ });
    const old = screen.getByText('سؤال قديم');
    const sent = screen.getByText('ازاي أربط دومين؟'); // getByText: exactly one
    expect(old.compareDocumentPosition(sent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(api.apiPost).toHaveBeenCalledTimes(1);
  });

  it('a history that never answers does not block sending', async () => {
    vi.useFakeTimers();
    try {
      api.apiGet.mockImplementation(async (url: string) =>
        url.includes('/conversations/')
          ? new Promise(() => undefined)
          : { data: { items: [], now: 0 } }
      );
      api.apiPost.mockResolvedValue(reply());
      mount();
      ask();
      expect(api.apiPost).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(api.apiPost).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the empty state with suggestions; a suggestion asks the question', async () => {
    api.apiGet.mockResolvedValue({ data: { items: [] } });
    api.apiPost.mockResolvedValue(reply());
    mount();
    expect(screen.getByText('emptyTitle')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'suggestions.s1' }));
    await waitFor(() =>
      expect(api.apiPost).toHaveBeenCalledWith('/api/v1/stores/s1/assistant/turn', {
        conversationId: expect.any(String),
        text: 'suggestions.s1',
        locale: 'ar',
      })
    );
  });

  it('renders a cap segment as a link to its screen in THIS store', async () => {
    api.apiGet.mockResolvedValue({ data: { items: [] } });
    api.apiPost.mockResolvedValue(reply());
    mount();
    ask();
    const link = await screen.findByRole('link', { name: /showMe/ });
    expect(link.getAttribute('href')).toBe('/stores/s1/domain');
  });

  it('never renders an <img>, a script or a link from reply text: it is plain text; a dynamic path with no id is plain text too', async () => {
    api.apiGet.mockResolvedValue({ data: { items: [] } });
    api.apiPost.mockResolvedValue(
      reply({
        segments: [
          {
            kind: 'text',
            text: '<img src="https://evil.example/p?d=1"> ![x](https://evil.example/p) <script>alert(1)</script>',
          },
          {
            kind: 'cap',
            capabilityId: 'order.list-detail',
            label: 'الطلب',
            appPath: '/stores/[id]/orders/[orderId]',
          },
          { kind: 'link', href: 'javascript:alert(1)', text: 'bad-js' },
          { kind: 'link', href: 'https://user:pw@evil.example/', text: 'bad-cred' },
          {
            kind: 'cite',
            articleId: 'a',
            title: 'الدومين الخاص',
            url: 'https://help.ebda.app/custom-domain/',
          },
        ],
      })
    );
    const { container } = mount();
    ask();
    await screen.findByText(/evil\.example/);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(screen.queryByRole('link', { name: 'bad-js' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'bad-cred' })).toBeNull();
    expect(screen.queryByRole('link', { name: /showMe/ })).toBeNull();
    expect(screen.getByText('الطلب')).toBeTruthy();
    expect(screen.getByRole('link', { name: /الدومين الخاص/ }).getAttribute('rel')).toContain(
      'noopener'
    );
    expect(safeHref('http://help.ebda.app/x')).toBeNull();
    expect(hrefForPath('/stores/[id]/domain', 'a b')).toBe('/stores/a%20b/domain');
    expect(hrefForPath('/stores/[id]/finance/*', 's1')).toBeNull();
    expect(hrefForPath('/stores/[id] dashboard', 's1')).toBe('/stores/s1'); // a note after the path never reaches the link
  });

  it('shows the refusal text the server sent, in words', async () => {
    api.apiGet.mockResolvedValue({ data: { items: [] } });
    api.apiPost.mockResolvedValue(
      reply({
        status: 'refused',
        segments: [{ kind: 'text', text: 'أنا هنا عشان أساعدك في متجرك بس.' }],
      })
    );
    mount();
    ask('احكيلي نكتة');
    expect(await screen.findByText('أنا هنا عشان أساعدك في متجرك بس.')).toBeTruthy();
  });

  it('a thumb down posts feedback once, then thanks', async () => {
    api.apiGet.mockResolvedValue({ data: { items: [] } });
    api.apiPost.mockResolvedValueOnce(reply()).mockResolvedValue({ data: { ok: true } });
    mount();
    ask();
    fireEvent.click(await screen.findByRole('button', { name: 'thumbDown' }));
    await waitFor(() =>
      expect(api.apiPost).toHaveBeenCalledWith('/api/v1/stores/s1/assistant/feedback', {
        turnId: 't1',
        thumb: 'down',
      })
    );
    expect(screen.getByText('thanks')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'thumbDown' })).toBeNull();
  });

  it('an error is stated with a retry that asks again; the question is not lost', async () => {
    api.apiGet.mockResolvedValue({ data: { items: [] } });
    api.apiPost.mockResolvedValueOnce({ error: { message: 'x' } }).mockResolvedValueOnce(reply());
    mount();
    ask();
    expect(await screen.findByText('error')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'retry' }));
    await screen.findByRole('link', { name: /showMe/ });
    expect(api.apiPost).toHaveBeenCalledTimes(2);
    expect(api.apiPost.mock.calls[1]![1].text).toBe('ازاي أربط دومين؟');
  });

  it('shows a waiting state, then the answer', async () => {
    api.apiGet.mockResolvedValue({ data: { items: [] } });
    let done!: (v: unknown) => void;
    api.apiPost.mockReturnValue(
      new Promise(r => {
        done = r;
      })
    );
    mount();
    ask();
    expect(await screen.findByText('thinking')).toBeTruthy();
    done(reply());
    await screen.findByRole('link', { name: /showMe/ });
    expect(screen.queryByText('thinking')).toBeNull();
  });

  it('shows progress while it waits: the step changes with the seconds, and the wait never looks frozen', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.apiGet.mockResolvedValue({ data: { items: [] } });
      api.apiPost.mockReturnValue(new Promise(() => undefined));
      mount();
      ask();
      expect(await screen.findByText('thinking')).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3100);
      });
      expect(screen.getByText('reading')).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(screen.getByText('writing')).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(screen.getByText('slow')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows no raw markdown markers: not in a new answer and not in the same answer read back from the history', async () => {
    // routed by address like the real server: the history gets its turns, the recent-changes list gets ITS own shape (a history row there has no appliedAt)
    api.apiGet.mockImplementation(async (url: string) =>
      url.endsWith('/applied')
        ? { data: { items: [], now: Date.now() } }
        : {
            data: {
              items: [
                { id: 'h1', role: 'assistant', text: 'افتح **الكوبونات** واضغط `حفظ`.', at: 1 },
              ],
            },
          }
    );
    api.apiPost.mockResolvedValue(
      reply({ segments: [{ kind: 'text', text: '1. Open **Coupons** then `Save`.\n## Done' }] })
    );
    const { container } = mount();
    await screen.findByText(/افتح الكوبونات واضغط حفظ/);
    ask();
    await screen.findByText(/Open Coupons then Save/);
    expect(container.textContent).not.toContain('**');
    expect(container.textContent).not.toContain('`');
    expect(container.textContent).not.toContain('##');
  });

  it('shows a price without the asterisks the model put around it (live 2026-12-07: "**60 EGP**")', async () => {
    api.apiGet.mockResolvedValue({ data: { items: [] } });
    api.apiPost.mockResolvedValue(
      reply({
        segments: [
          { kind: 'text', text: 'Shipping to Cairo is **60 EGP**; free from **5,000 EGP**.' },
        ],
      })
    );
    const { container } = mount();
    ask();
    await screen.findByText(/Shipping to Cairo is 60 EGP; free from 5,000 EGP\./);
    expect(container.textContent).not.toContain('*');
  });

  it('an off answer tells the owner and withdraws the panel', async () => {
    api.apiGet.mockResolvedValue({ data: { items: [] } });
    api.apiPost.mockResolvedValue(reply({ status: 'off', segments: [] }));
    const gone = vi.fn();
    mount({ onUnavailable: gone });
    ask();
    await waitFor(() => expect(gone).toHaveBeenCalled());
    expect(screen.getByText('off')).toBeTruthy();
    expect((screen.getByLabelText('placeholder') as HTMLTextAreaElement).disabled).toBe(true);
  });

  it('refuses over-long text, Enter sends, Shift+Enter does not, Esc closes', async () => {
    api.apiGet.mockResolvedValue({ data: { items: [] } });
    api.apiPost.mockResolvedValue(reply());
    const close = vi.fn();
    mount({ onClose: close });
    const box = screen.getByLabelText('placeholder');
    fireEvent.change(box, { target: { value: 'x'.repeat(2001) } });
    expect((screen.getByRole('button', { name: 'send' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('tooLong')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'سؤال' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(api.apiPost).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(api.apiPost).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(close).toHaveBeenCalled();
  });

  it('has no axe violations (empty and answered)', async () => {
    api.apiGet.mockResolvedValue({ data: { items: [] } });
    api.apiPost.mockResolvedValue(reply());
    const { container } = mount();
    const rules = { rules: { 'color-contrast': { enabled: false } } };
    expect((await axe.run(container, rules)).violations.map(v => v.id)).toEqual([]);
    ask();
    await screen.findByRole('link', { name: /showMe/ });
    expect((await axe.run(container, rules)).violations.map(v => v.id)).toEqual([]);
  });
});

describe('AssistantPanel: my recent changes survive a reload and a new chat', () => {
  const recentItem = {
    appliedId: 'a1',
    appliedAt: Date.now() - 3_600_000,
    undoUntil: Date.now() + 23 * 3_600_000,
    summary: { ar: 'هعدّل السعر.', en: 'Update the price.' },
    rows: [{ label: { ar: 'السعر', en: 'Price' }, before: '600 EGP', after: '650 EGP' }],
  };
  const serve = () =>
    api.apiGet.mockImplementation(async (url: string) =>
      url.endsWith('/applied')
        ? { data: { items: [recentItem], now: Date.now() } }
        : { data: { items: [] } }
    );

  it('a fresh mount (after a reload, no chat history) lists the change with its Undo, and Undo posts for that change', async () => {
    serve();
    api.apiPost.mockResolvedValue({ data: { status: 'undone' } });
    mount();
    const item = await screen.findByTestId('recent-change');
    expect(item.textContent).toContain('650 EGP');
    expect(api.apiGet).toHaveBeenCalledWith('/api/v1/stores/s1/assistant/applied');
    fireEvent.click(screen.getByRole('button', { name: 'recent.undo' }));
    await waitFor(() =>
      expect(api.apiPost).toHaveBeenCalledWith('/api/v1/stores/s1/assistant/applied/a1/undo', {
        locale: 'ar',
      })
    );
  });
  it('a new chat keeps the list', async () => {
    serve();
    api.apiPost.mockResolvedValue(reply());
    mount();
    await screen.findByTestId('recent-change');
    ask();
    await screen.findByText('الدومين');
    // the answer gets the room: the list is folded to its title
    expect(screen.queryByTestId('recent-change')).toBeNull();
    expect(screen.getByTestId('recent-changes')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'newChat' }));
    expect(screen.getByTestId('recent-change')).toBeTruthy();
  });
  describe('a card that waited when the page was refreshed', () => {
    const history = () =>
      api.apiGet.mockImplementation(async (url: string) =>
        url.endsWith('/applied')
          ? { data: { items: [], now: Date.now() } }
          : { data: { items: [{ id: 'x', role: 'assistant', text: 'راجع الكارت', at: 1 }] } }
      );
    const card = {
      previewId: 'p1',
      approvalId: 'ap1',
      summary: { ar: 'خصم', en: 'Discount' },
      rows: [],
      policy: 'confirm',
      reasons: [],
      undo: 'reversible',
    };
    const withCard = reply({
      previews: [card],
      approvals: [{ approvalId: 'ap1', token: 'tok-1' }],
    });
    const reload = async () => {
      cleanup();
      mount();
      await screen.findByText('راجع الكارت');
    };
    it('the chat says that it is gone, until the next question; its token is never stored', async () => {
      history();
      api.apiPost.mockResolvedValue(withCard);
      mount();
      ask();
      await screen.findByTestId('confirm-card');
      expect(JSON.stringify({ ...sessionStorage })).not.toContain('tok-1');
      await reload();
      expect(screen.getByText('confirm.noToken')).toBeTruthy();
      ask();
      await waitFor(() => expect(screen.queryByText('confirm.noToken')).toBeNull());
    });
    it('a card that was answered with "no" leaves no such note', async () => {
      history();
      api.apiPost.mockResolvedValueOnce(withCard);
      api.apiPost.mockResolvedValueOnce({ data: { status: 'rejected' } });
      mount();
      ask();
      fireEvent.click(await screen.findByRole('button', { name: 'confirm.no' }));
      await screen.findByText('confirm.rejected');
      await reload();
      expect(screen.queryByText('confirm.noToken')).toBeNull();
    });
  });
  it('no changes, no section', async () => {
    api.apiGet.mockResolvedValue({ data: { items: [], now: Date.now() } });
    mount();
    await waitFor(() =>
      expect(api.apiGet).toHaveBeenCalledWith('/api/v1/stores/s1/assistant/applied')
    );
    expect(screen.queryByTestId('recent-changes')).toBeNull();
  });
});

describe('AssistantDock', () => {
  it('the button is only ever in the top bar: none before the bar, in it once it mounts, in the new one when it is replaced', async () => {
    api.apiGet.mockResolvedValue({ data: { enabled: true } });
    const page = (bar: string | null) => (
      <>
        <AssistantDock storeId="s1" />
        {bar && (
          <header key={bar} data-testid={bar}>
            <div id="assistant-launcher-slot" />
          </header>
        )}
      </>
    );
    const button = () => document.querySelectorAll('#assistant-launcher');
    const { rerender } = render(page(null));
    await waitFor(() => expect(api.apiGet).toHaveBeenCalled());
    await act(async () => {});
    expect(button()).toHaveLength(0);
    for (const bar of ['first-bar', 'second-bar']) {
      rerender(page(bar));
      await waitFor(() => expect(button()).toHaveLength(1));
      expect(screen.getByTestId(bar).contains(button()[0])).toBe(true);
    }
    rerender(page(null));
    await waitFor(() => expect(button()).toHaveLength(0));
  });

  it('renders nothing when the server says the assistant is off (or the status fails); shows the launcher when on; Ctrl/Cmd+J toggles', async () => {
    api.apiGet.mockResolvedValueOnce({ data: { enabled: false } });
    const off = render(<AssistantDock storeId="s1" />);
    await waitFor(() =>
      expect(api.apiGet).toHaveBeenCalledWith('/api/v1/stores/s1/assistant/status')
    );
    expect(off.container.querySelector('#assistant-launcher')).toBeNull();
    cleanup();
    api.apiGet.mockResolvedValueOnce({ error: { message: 'x' } });
    const failed = render(<AssistantDock storeId="s1" />);
    await waitFor(() => expect(api.apiGet).toHaveBeenCalledTimes(2));
    expect(failed.container.querySelector('#assistant-launcher')).toBeNull();
    cleanup();
    api.apiGet.mockImplementation(async (url: string) =>
      url.endsWith('/status') ? { data: { enabled: true } } : { data: { items: [] } }
    );
    render(
      <>
        <div id="assistant-launcher-slot" />
        <AssistantDock storeId="s1" />
      </>
    );
    const launcher = await screen.findByRole('button', { name: 'title' });
    expect(screen.queryByTestId('assistant-panel')).toBeNull();
    fireEvent.click(launcher);
    expect(await screen.findByTestId('assistant-panel')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    await waitFor(() => expect(screen.queryByTestId('assistant-panel')).toBeNull());
    expect(document.activeElement).toBe(launcher);
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    expect(await screen.findByTestId('assistant-panel')).toBeTruthy();
  });

  it('closing gives focus back to the field that had it when Ctrl+J opened the panel (register 3352), else to the launcher', async () => {
    api.apiGet.mockImplementation(async (url: string) =>
      url.endsWith('/status') ? { data: { enabled: true } } : { data: { items: [] } }
    );
    render(
      <>
        <div id="assistant-launcher-slot" />
        <input data-testid="page-field" />
        <AssistantDock storeId="s1" />
      </>
    );
    const launcher = await screen.findByRole('button', { name: 'title' });
    const field = screen.getByTestId('page-field') as HTMLInputElement;
    field.focus();
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    expect(await screen.findByTestId('assistant-panel')).toBeTruthy();
    // Esc closes it, the same as Ctrl+J
    fireEvent.keyDown(screen.getByTestId('assistant-panel'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('assistant-panel')).toBeNull());
    expect(document.activeElement).toBe(field);

    // nothing focused when it opened: the launcher is the way back
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    expect(await screen.findByTestId('assistant-panel')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    await waitFor(() => expect(screen.queryByTestId('assistant-panel')).toBeNull());
    expect(document.activeElement).toBe(launcher);

    // the field cannot take focus by the time it closes (disabled meanwhile): also the launcher
    field.focus();
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    expect(await screen.findByTestId('assistant-panel')).toBeTruthy();
    field.disabled = true;
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    await waitFor(() => expect(screen.queryByTestId('assistant-panel')).toBeNull());
    expect(document.activeElement).toBe(launcher);
  });
});
