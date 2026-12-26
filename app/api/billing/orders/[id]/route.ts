import { expireUnpaidOrders } from '@/lib/expire-orders';
import { CHECKOUT_EXPIRED } from '@/lib/order-expiration';
import { after, NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentUser } from '@/lib/auth';
import { getOrCreateAppSetting } from '@/lib/billing';
import { CHECKOUT_HEADERS, CHECKOUT_PENDING, checkoutOrderSelect, orderCheckoutChannel } from '@/lib/checkout';
import { getCreemConfig } from '@/lib/creem';
import { notifyAdminsPendingOrder, notifyUserPendingOrder } from '@/lib/email';
import { normalizePaymentReference } from '@/lib/payment-core.mjs';
import { prisma } from '@/lib/prisma';
import { sameOriginResponse } from '@/lib/request-security';

type Context = { params: Promise<{ id: string }> };
const orderAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('cancel') }).strict(),
  z.object({ action: z.literal('submitPayment'), reference: z.string().trim().min(8).max(64) }).strict(),
]);

export async function GET(request: NextRequest, { params }: Context) {
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: '请先登录。' }, { status: 401, headers: CHECKOUT_HEADERS });
  const { id } = await params;
  if (id.length > 100) return NextResponse.json({ error: '订单不存在。' }, { status: 404, headers: CHECKOUT_HEADERS });
  await expireUnpaidOrders({ id, userId: user.id });
  const storedOrder = await prisma.purchaseOrder.findFirst({
    where: { id, userId: user.id }, select: { ...checkoutOrderSelect, productId: true, creemCheckoutMode: true },
  });
  if (!storedOrder) return NextResponse.json({ error: '订单不存在。' }, { status: 404, headers: CHECKOUT_HEADERS });
  const { creemCheckoutMode, ...order } = storedOrder;
  const creemUrl = `/api/billing/orders/${encodeURIComponent(id)}/creem`;
  if (creemCheckoutMode) {
    const available = order.status === CHECKOUT_PENDING && getCreemConfig()?.mode === creemCheckoutMode;
    return NextResponse.json({
      order,
      automaticPayment: true,
      channel: available ? { kind: 'hosted', url: creemUrl } : null,
    }, { headers: CHECKOUT_HEADERS });
  }
  const channel = order.status === CHECKOUT_PENDING ? orderCheckoutChannel(order, await getOrCreateAppSetting()) : null;
  const clientChannel = channel?.kind === 'qr' ? { kind: 'qr' } : channel;
  if (channel?.kind === 'hosted' && order.paymentMethod === 'creem') {
    return NextResponse.json({
      order,
      channel: { kind: 'hosted', url: creemUrl },
    }, { headers: CHECKOUT_HEADERS });
  }
  return NextResponse.json({ order, channel: clientChannel }, { headers: CHECKOUT_HEADERS });
}

export async function PATCH(request: NextRequest, { params }: Context) {
  const originError = sameOriginResponse(request);
  if (originError) return originError;
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: '请先登录。' }, { status: 401, headers: CHECKOUT_HEADERS });
  const body = orderAction.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: '请填写付款凭证编号（8–64 位）。' }, { status: 400, headers: CHECKOUT_HEADERS });
  const { id } = await params;
  if (id.length > 100) return NextResponse.json({ error: '订单不存在。' }, { status: 404, headers: CHECKOUT_HEADERS });
  const action = body.data;
  try {
    const result = await prisma.$transaction(async (tx) => {
      // Use the same lock as administrator fulfillment and rejection.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`guanyu-order:${id}`}))`;
      await expireUnpaidOrders({ id, userId: user.id }, tx);
      const order = await tx.purchaseOrder.findFirst({ where: { id, userId: user.id } });
      if (!order) return { status: 404, error: '订单不存在。' };
      if (action.action === 'cancel') {
        if (['CANCELLED', CHECKOUT_EXPIRED].includes(order.status)) return { status: 200, orderStatus: order.status };
        if (![CHECKOUT_PENDING, 'PENDING', 'pending'].includes(order.status)) return { status: 409, error: '订单已进入处理流程，已付款请联系管理员核对。' };
        await tx.purchaseOrder.update({ where: { id }, data: { status: 'CANCELLED' } });
        return { status: 200, orderStatus: 'CANCELLED' };
      }
      if (order.creemCheckoutMode) return { status: 409, error: '此订单由 Creem 自动确认，请刷新订单状态。' };
      const reference = normalizePaymentReference(order.paymentMethod, action.reference);
      if (!reference) return { status: 400, error: '付款凭证编号格式无效，请核对付款记录。' };
      if (order.status === 'PAYMENT_SUBMITTED' && order.providerTransactionId === reference) {
        return { status: 200, orderStatus: order.status };
      }
      // A manual transfer can finish just before expiration. Accept its
      // reference for human review while the payment entry stays closed.
      if (![CHECKOUT_PENDING, CHECKOUT_EXPIRED].includes(order.status)) return { status: 409, error: '订单状态已经变化，请刷新收银台。' };
      const submitted = await tx.purchaseOrder.update({
        where: { id },
        data: { status: 'PAYMENT_SUBMITTED', paymentNote: reference, providerTransactionId: reference },
      });
      return { status: 200, orderStatus: submitted.status, submitted };
    });
    if (result.submitted) {
      const order = result.submitted;
      const data = { userEmail: user.email, orderId: id, packageName: order.packageName, amountCents: order.amountCents, currency: order.currency, points: order.points, paymentMethod: order.paymentMethod, paymentNote: order.paymentNote };
      after(async () => {
        const deliveries = await Promise.allSettled([
          notifyAdminsPendingOrder({ ...data, userId: user.id, orderCreatedAt: order.createdAt }),
          ...(user.emailVerified ? [notifyUserPendingOrder(data)] : []),
        ]);
        if (deliveries.some(delivery => delivery.status === 'rejected' || !delivery.value.accepted)) {
          console.error('[checkout] Payment submission notification was unavailable.');
        }
      });
    }
    return NextResponse.json(result.error ? { error: result.error } : { id, status: result.orderStatus }, { status: result.status, headers: CHECKOUT_HEADERS });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      return NextResponse.json({ error: '此流水号已提交，请核对付款记录或联系管理员。' }, { status: 409, headers: CHECKOUT_HEADERS });
    }
    return NextResponse.json({ error: '订单处理暂时不可用，请刷新状态后重试。' }, { status: 503, headers: CHECKOUT_HEADERS });
  }
}
