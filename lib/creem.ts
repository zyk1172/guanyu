import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const productId = z.string().regex(/^prod_[A-Za-z0-9]+$/).max(100);
const checkoutId = z.string().regex(/^ch_[A-Za-z0-9]+$/).max(100);
const mode = z.enum(['test', 'prod']);
const money = z.number().int().nonnegative();
const checkoutBinding = z.object({
  id: checkoutId,
  mode,
  request_id: z.string(),
  metadata: z.object({ guanyu_order_id: z.string() }),
});

const sessionSchema = checkoutBinding.extend({
  status: z.enum(['pending', 'processing', 'completed', 'expired']),
  checkout_url: z.string().optional().nullable(),
  product: z.union([productId, z.object({ id: productId })]),
});

const completedPayment = checkoutBinding.extend({
  status: z.literal('completed'),
  units: z.literal(1),
  order: z.object({
    id: z.string().regex(/^ord_[A-Za-z0-9]+$/).max(100),
    status: z.literal('paid'),
    type: z.literal('onetime'),
    product: productId,
    currency: z.string(),
    amount: money,
    sub_total: money,
    tax_amount: money,
    discount_amount: money.nullish(),
    amount_due: money,
    amount_paid: money,
  }),
});

type CheckoutSession = z.infer<typeof sessionSchema>;
export type CreemPayment = z.infer<typeof completedPayment> & { eventId: string };
type CreemMode = z.infer<typeof mode>;
type OrderBinding = {
  id: string;
  creemProductId: string | null;
  creemCheckoutMode: string | null;
  creemCheckoutId: string | null;
};
type OrderPrice = { amountCents: number; currency: string };

export function getCreemMode(): CreemMode {
  return process.env.CREEM_TEST_MODE === 'true' ? 'test' : 'prod';
}

export function getCreemWebhookSecret() {
  return process.env.CREEM_WEBHOOK_SECRET?.trim() || '';
}

export function getCreemConfig() {
  const apiKey = process.env.CREEM_API_KEY?.trim();
  if (!apiKey || !getCreemWebhookSecret()) return null;
  try {
    const site = new URL(process.env.NEXTAUTH_URL || process.env.APP_URL || '');
    if (site.protocol !== 'https:' && !(site.protocol === 'http:' && site.hostname === 'localhost')) return null;
    return { apiKey, mode: getCreemMode(), siteOrigin: site.origin };
  } catch {
    return null;
  }
}

type CreemConfig = NonNullable<ReturnType<typeof getCreemConfig>>;

export function creemOrderReturnUrl(config: CreemConfig, orderId: string) {
  const url = new URL('/checkout/' + encodeURIComponent(orderId), config.siteOrigin);
  url.searchParams.set('creem_return', '1');
  return url;
}

function creemRequestId(orderId: string) {
  return 'guanyu_' + orderId;
}

function matchesCreemBinding(session: z.infer<typeof checkoutBinding>, order: OrderBinding) {
  return session.mode === order.creemCheckoutMode
    && session.request_id === creemRequestId(order.id)
    && session.metadata.guanyu_order_id === order.id;
}

export function matchesCreemPayment(payment: CreemPayment, order: OrderBinding & OrderPrice) {
  const receipt = payment.order;
  return matchesCreemBinding(payment, order)
    && payment.id === order.creemCheckoutId
    && receipt.product === order.creemProductId
    && receipt.currency === order.currency
    && receipt.amount === order.amountCents
    && receipt.sub_total === order.amountCents
    && !receipt.discount_amount
    && receipt.amount_due === receipt.sub_total + receipt.tax_amount
    && receipt.amount_paid === receipt.amount_due;
}

export function verifyCreemSignature(body: Buffer, signature: string, secret: string) {
  if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

const webhookEvent = z.object({
  id: z.string().regex(/^evt_[A-Za-z0-9]+$/).max(100),
  eventType: z.string(),
  object: z.unknown(),
});

export function parseCreemPayment(body: unknown, expectedMode: CreemMode) {
  const envelope = webhookEvent.safeParse(body);
  if (!envelope.success) return { kind: 'invalid' as const };
  if (envelope.data.eventType !== 'checkout.completed') return { kind: 'ignored' as const };
  const binding = checkoutBinding.safeParse(envelope.data.object);
  // Hosted links used by existing manual orders do not carry our server-generated request ID.
  if (!binding.success || !/^guanyu_[A-Za-z0-9_-]{1,100}$/.test(binding.data.request_id)) return { kind: 'ignored' as const };
  const payment = completedPayment.safeParse(envelope.data.object);
  if (!payment.success || payment.data.mode !== expectedMode) return { kind: 'invalid' as const };
  return { kind: 'payment' as const, payment: { ...payment.data, eventId: envelope.data.id } };
}

async function creemApi(config: CreemConfig, path: string, query: URLSearchParams, body?: Record<string, unknown>) {
  const host = config.mode === 'test' ? 'https://test-api.creem.io' : 'https://api.creem.io';
  const url = new URL(path, host);
  url.search = query.toString();
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-api-key': config.apiKey, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new Error('Creem API unavailable');
  }
  return response.json() as Promise<unknown>;
}

const creemProduct = z.object({
  id: productId,
  mode,
  price: money,
  currency: z.string(),
  billing_type: z.literal('onetime'),
  tax_mode: z.literal('exclusive'),
  status: z.literal('active'),
  pay_what_you_want: z.boolean().optional(),
});

export async function requestCreemSession(config: CreemConfig, order: OrderBinding & OrderPrice) {
  if (order.creemCheckoutMode !== config.mode || !order.creemProductId) return null;

  let body: Record<string, unknown> | undefined;
  if (!order.creemCheckoutId) {
    const product = creemProduct.parse(await creemApi(config, '/v1/products', new URLSearchParams({ product_id: order.creemProductId })));
    if (product.id !== order.creemProductId || product.mode !== config.mode || product.price !== order.amountCents
      || product.currency !== order.currency || product.pay_what_you_want) return null;
    body = {
      product_id: order.creemProductId,
      units: 1,
      request_id: creemRequestId(order.id),
      success_url: creemOrderReturnUrl(config, order.id).href,
      metadata: { guanyu_order_id: order.id },
    };
  }

  const query = new URLSearchParams(order.creemCheckoutId ? { checkout_id: order.creemCheckoutId } : {});
  const session = sessionSchema.parse(await creemApi(config, '/v1/checkouts', query, body));
  const sessionProductId = typeof session.product === 'string' ? session.product : session.product.id;
  if (!matchesCreemBinding(session, order) || sessionProductId !== order.creemProductId
    || (order.creemCheckoutId && session.id !== order.creemCheckoutId)) return null;
  return session;
}

export function creemSessionUrl(session: CheckoutSession, productId: string) {
  try {
    if (!session.checkout_url) return null;
    const url = new URL(session.checkout_url);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null;
    const path = url.pathname.replace(/\/$/, '');
    if (url.hostname === 'checkout.creem.io' && path === '/' + session.id) return url;
    const prefix = session.mode === 'test' ? '/test/checkout/' : '/checkout/';
    if ((url.hostname === 'www.creem.io' || url.hostname === 'creem.io')
      && path === prefix + productId + '/' + session.id) {
      url.hostname = 'www.creem.io';
      return url;
    }
  } catch { /* The API must return a trusted checkout URL. */ }
  return null;
}
