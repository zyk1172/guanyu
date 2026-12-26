export const CHECKOUT_PENDING = 'CHECKOUT_PENDING';
export const CHECKOUT_EXPIRED = 'EXPIRED';
export const CHECKOUT_WINDOW_MS = 10 * 60_000;

export function checkoutDeadline(createdAt: string | Date) {
  return new Date(new Date(createdAt).getTime() + CHECKOUT_WINDOW_MS);
}
