const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The printed order number (EB-1234, ORD-20240101-0007): letters, digits and dashes, at least one digit.
const ORDER_NUMBER = /^(?=.*\d)[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/**
 * STORE-QA-33: `/orders/invoices` (a guessed sub-path) is not an order id: the page answers 404, never an endless
 * "loading order". An order opened by its printed NUMBER stays valid (the page swaps it for the id after loading).
 */
export function isOrderId(value: string | null | undefined): boolean {
  const v = value ?? '';
  return UUID.test(v) || ORDER_NUMBER.test(v);
}
