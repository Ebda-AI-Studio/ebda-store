// @vitest-environment jsdom
/** The add button says "added" only when the add did not answer false (the cart's failed add). */
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AddToCartButton } from '@ebda/ui';

afterEach(cleanup);

async function press(answer: boolean | void, iconOnly = false) {
  render(<AddToCartButton productId="p1" iconOnly={iconOnly} onAddToCart={async () => answer} />);
  await act(async () => {
    fireEvent.click(screen.getByRole('button'));
  });
}

describe('AddToCartButton after the answer', () => {
  it.each([false, true])('a failed add leaves the button as it was (icon only: %s)', async icon => {
    await press(false, icon);
    expect(screen.queryByRole('button', { name: /added/i })).toBeNull();
    expect(screen.getByRole('button', { name: /add to cart/i })).toBeTruthy();
  });

  it.each([true, undefined])('says added when the handler answers %s', async answer => {
    await press(answer);
    expect(screen.getByRole('button', { name: /added/i })).toBeTruthy();
  });
});
