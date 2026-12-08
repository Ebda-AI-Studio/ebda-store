// @vitest-environment jsdom
/** The signed-in shopper's own details fill the checkout; nothing typed is replaced and nobody sees another person's. */
import { useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/lib/api', () => ({ api }));

import { mayShowStoredForm, isOtherPersonsCopy, useAccountPrefill } from './useAccountPrefill';
import { forgetCheckoutOnSignOut, loadCheckoutInfo, saveCheckoutInfo } from './savedCheckout';

const EMPTY = {
  email: '',
  firstName: '',
  lastName: '',
  phone: '',
  governorate: '',
  area: '',
  street: '',
  building: '',
  floor: '',
  apartment: '',
  landmark: '',
  notes: '',
  address: '',
};
const mona = { id: 'u1', email: 'mona@example.com', firstName: 'Mona', lastName: 'A', phone: '1' };
const omar = { id: 'u2', email: 'omar@example.com', firstName: 'Omar', lastName: 'B', phone: '2' };
const home = { governorate: 'Cairo', area: 'Maadi', street: 'Street 9', building: '4' };
type User = typeof mona | null;

function rig(user: User, start: Partial<typeof EMPTY> = {}, authLoading = false) {
  const setSelectedArea = vi.fn();
  const setSaveInfo = vi.fn();
  const hook = renderHook(
    (p: { user: User; authLoading: boolean }) => {
      const [form, setForm] = useState({ ...EMPTY, ...start });
      useAccountPrefill({
        storeId: 's1',
        ...p,
        area: form.area,
        setForm,
        setSelectedArea,
        setSaveInfo,
      });
      return form;
    },
    { initialProps: { user, authLoading } }
  );
  return { ...hook, setSelectedArea, setSaveInfo };
}
const settle = () => act(async () => {});

/** Node's own (file-less) localStorage hides the jsdom one, so the test brings a plain store. */
function memoryStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

beforeEach(() => {
  sessionStorage.clear();
  Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
  api.get.mockReset().mockResolvedValue({ success: true, data: { addresses: [home] } });
});
afterEach(cleanup);

describe('useAccountPrefill', () => {
  it('fills name, phone, e-mail and the default address, and the delivery area follows', async () => {
    const r = rig(mona);
    await settle();
    expect(r.result.current).toMatchObject({
      email: 'mona@example.com',
      firstName: 'Mona',
      phone: '1',
      ...home,
    });
    expect(r.setSelectedArea).toHaveBeenLastCalledWith('Maadi');
  });

  it('a guest gets nothing and no address is asked for', async () => {
    const r = rig(null);
    await settle();
    expect(r.result.current).toEqual(EMPTY);
    expect(api.get).not.toHaveBeenCalled();
  });

  it('never replaces what was typed, and puts no account address under another name', async () => {
    const r = rig(mona, { firstName: 'Salma', email: 'salma@example.com' });
    await settle();
    expect(r.result.current).toEqual({
      ...EMPTY,
      firstName: 'Salma',
      email: 'salma@example.com',
    });
  });

  it('failed address read: the contact is still filled', async () => {
    api.get.mockRejectedValue(new Error('offline'));
    const r = rig(mona);
    await settle();
    expect(r.result.current).toMatchObject({ firstName: 'Mona', street: '' });
  });

  it('another account in the same tab gets its own details, never the first one’s', async () => {
    const r = rig(mona);
    await settle();
    api.get.mockResolvedValue({ success: true, data: { addresses: [] } });
    r.rerender({ user: omar, authLoading: false });
    await settle();
    expect(r.result.current).toEqual({
      ...EMPTY,
      email: 'omar@example.com',
      firstName: 'Omar',
      lastName: 'B',
      phone: '2',
    });
  });

  it('a session that ended empties the form and its stored copy', async () => {
    const r = rig(mona);
    await settle();
    sessionStorage.setItem('force-checkout-form-s1', '{"firstName":"Mona"}');
    r.rerender({ user: null, authLoading: false });
    await settle();
    expect(r.result.current).toEqual(EMPTY);
    expect(sessionStorage.getItem('force-checkout-form-s1')).toBeNull();
  });

  it('a slow address answer of the first account never lands in the second one’s form', async () => {
    let answer: (v: unknown) => void = () => {};
    api.get.mockReturnValueOnce(new Promise(res => (answer = res)));
    const r = rig(mona);
    api.get.mockResolvedValue({ success: true, data: { addresses: [] } });
    r.rerender({ user: omar, authLoading: false });
    await act(async () => answer({ success: true, data: { addresses: [home] } }));
    expect(r.result.current).toMatchObject({ firstName: 'Omar', street: '', area: '' });
  });

  it('a device copy that names somebody else gives way to the account', async () => {
    const copy = { ...EMPTY, email: 'omar@example.com', firstName: 'Omar', street: 'Street 1' };
    saveCheckoutInfo('s1', { ...copy, governorateAr: '', areaAr: '' });
    const r = rig(mona, copy);
    await settle();
    expect(r.result.current).toMatchObject({ firstName: 'Mona', street: 'Street 9' });
    expect(isOtherPersonsCopy({ ...copy, governorateAr: '', areaAr: '' }, omar)).toBe(false);
  });

  it('a copy saved while signed in is for that account only: not for a guest, an ended session or a second account', () => {
    const copy = { ...EMPTY, email: mona.email, governorateAr: '', areaAr: '', ownerId: 'u1' };
    expect(isOtherPersonsCopy(copy, mona)).toBe(false);
    expect(isOtherPersonsCopy(copy, null)).toBe(true);
    expect(isOtherPersonsCopy(copy, omar)).toBe(true);
    // the same e-mail typed by hand does not make it the second account's copy
    expect(isOtherPersonsCopy({ ...copy, email: omar.email }, omar)).toBe(true);
    // a guest's own "save my info" still comes back to a guest
    expect(isOtherPersonsCopy({ ...copy, ownerId: undefined }, null)).toBe(false);
  });

  it('a sign-out leaves nothing for the guest who uses the device next', async () => {
    const first = rig(mona);
    await settle();
    sessionStorage.setItem('force-checkout-form-s1', JSON.stringify(first.result.current));
    saveCheckoutInfo('s1', { ...first.result.current, governorateAr: '', areaAr: '' });
    first.unmount();
    forgetCheckoutOnSignOut('s1');
    expect(loadCheckoutInfo('s1')).toBeNull();
    expect(mayShowStoredForm('s1', null, false)).toBe(false);
    const guest = rig(null);
    await settle();
    expect(guest.result.current).toEqual(EMPTY);
    expect(sessionStorage.getItem('force-checkout-form-s1')).toBeNull();
    expect(mayShowStoredForm('s1', null, false)).toBe(true); // from here on the form is the guest's own
  });

  it('a page the Back button kept is loaded again when it showed an account, and left alone for a guest', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    const show = (persisted: boolean) =>
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
    const guest = rig(null);
    show(true);
    expect(reload).not.toHaveBeenCalled();
    guest.unmount();
    rig(mona);
    await settle();
    show(false);
    expect(reload).not.toHaveBeenCalled();
    show(true);
    expect(reload).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('the stored form waits for the sign-in and is shown only to its owner', async () => {
    expect(mayShowStoredForm('s1', null, true)).toBe(true); // a guest's own form, as before
    rig(mona);
    await settle();
    expect(mayShowStoredForm('s1', null, true)).toBe(false);
    expect(mayShowStoredForm('s1', 'u2', false)).toBe(false);
    expect(mayShowStoredForm('s1', null, false)).toBe(false);
    expect(mayShowStoredForm('s1', 'u1', false)).toBe(true);
  });
});
