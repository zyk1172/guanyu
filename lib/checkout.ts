import type { PurchaseOrder } from '@/lib/generated/prisma/client';
import { getPaymentUrl, getProduct, type CheckoutPaymentMethod, type ProductId } from './product-catalog';

export const CHECKOUT_PENDING = 'CHECKOUT_PENDING';
export const CHECKOUT_HEADERS = { 'Cache-Control': 'private, no-store' };

export function checkoutChannel(productId: ProductId, method: CheckoutPaymentMethod, setting: Record<string, unknown>) {
  const configuredLink = getPaymentUrl(productId, method, setting);
  if (configuredLink) {
    try {
      const url = new URL(configuredLink);
      const creemPath = process.env.CREEM_TEST_MODE === 'true'
        ? /^\/test\/payment\/prod_[A-Za-z0-9]+\/?$/
        : /^\/payment\/prod_[A-Za-z0-9]+\/?$/;
      const trustedTarget = method === 'creem'
        ? (['creem.io', 'www.creem.io'].includes(url.hostname) && creemPath.test(url.pathname))
        : url.hostname === 'qr.alipay.com' && /^\/[a-z\d]+\/?$/i.test(url.pathname);
      if (trustedTarget && url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash && !url.search) {
        return { kind: 'hosted' as const, url: url.href };
      }
    } catch { /* Invalid checkout configuration is unavailable. */ }
    return null;
  }
  return method === 'alipay_qr' && (!setting.alipayQrImageUrl || setting.alipayQrImageUrl === '/alipay-qr.jpg')
    ? { kind: 'qr' as const, file: 'alipay-qr.jpg' }
    : null;
}

export const checkoutOrderSelect = {
  id: true, packageName: true, amountCents: true, currency: true, points: true, proAccessDays: true, status: true,
  paymentMethod: true, createdAt: true, paidAt: true, fulfilledAt: true, confirmedAt: true,
} as const;

export type CheckoutOrder = Pick<PurchaseOrder, keyof typeof checkoutOrderSelect>;

export function orderCheckoutChannel(order: CheckoutOrder & { productId: string }, setting: Record<string, unknown>) {
  if (order.status !== CHECKOUT_PENDING || (order.productId !== 'STARTER' && order.productId !== 'PRO')
    || (order.paymentMethod !== 'alipay_qr' && order.paymentMethod !== 'creem')) return null;
  const channel = checkoutChannel(order.productId, order.paymentMethod, setting);
  const product = getProduct(order.productId, order.paymentMethod);
  if (channel?.kind === 'hosted' && (product.amountCents !== order.amountCents || product.currency !== order.currency)) return null;
  if (channel?.kind === 'hosted' && order.paymentMethod === 'creem') {
    const url = new URL(channel.url);
    url.searchParams.set('metadata[guanyu_order_id]', order.id);
    return { kind: channel.kind, url: url.href };
  }
  return channel;
}
