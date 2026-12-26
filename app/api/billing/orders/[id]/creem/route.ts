import { CHECKOUT_EXPIRED } from '@/lib/order-expiration';
import { expireUnpaidOrders } from '@/lib/expire-orders';
import { getCurrentUser } from '@/lib/auth';
import { CHECKOUT_HEADERS, CHECKOUT_PENDING, checkoutOrderSelect, openCreemCheckout, orderCheckoutChannel } from '@/lib/checkout';
import { creemOrderReturnUrl, creemSessionUrl, getCreemConfig, requestCreemSession } from '@/lib/creem';
import { prisma } from '@/lib/prisma';

const headers = { ...CHECKOUT_HEADERS, 'Referrer-Policy': 'no-referrer' };
const sessionFields = {
  ...checkoutOrderSelect, productId: true, creemProductId: true, creemCheckoutMode: true, creemCheckoutId: true,
} as const;

function checkoutError(message: string, status: number) {
  return Response.json({ error: message }, { status, headers });
}

function redirect(location: URL) {
  return new Response(null, { status: 303, headers: { ...headers, Location: location.href } });
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser(request);
  if (!user) return Response.json({ error: '请先登录。' }, { status: 401, headers });

  const { id } = await params;
  if (id.length <= 100) await expireUnpaidOrders({ id, userId: user.id });
  const order = id.length <= 100 && await prisma.purchaseOrder.findFirst({
    where: { id, userId: user.id, paymentMethod: 'creem' },
    select: sessionFields,
  });
  if (order && order.status === CHECKOUT_EXPIRED) return checkoutError('订单已过期，请返回点数充值重新下单。', 409);
  if (!order || order.status !== CHECKOUT_PENDING) return checkoutError('此订单的 Creem 付款入口不可用。', 404);

  if (order.creemProductId) {
    const config = getCreemConfig();
    if (!config || config.mode !== order.creemCheckoutMode) return checkoutError('Creem 暂不可用，请稍后重试。', 503);
    try {
      let session = await requestCreemSession(config, order);
      if (session?.status === 'pending' && !order.creemCheckoutId && creemSessionUrl(session, order.creemProductId)) {
        // Publish exactly one session for this order. A concurrent request that
        // creates another session can only redirect to the one already saved.
        const saved = await prisma.purchaseOrder.updateMany({
          where: { id, status: CHECKOUT_PENDING, creemCheckoutId: null },
          data: { creemCheckoutId: session.id },
        });
        if (!saved.count) {
          const current = await prisma.purchaseOrder.findUnique({ where: { id }, select: sessionFields });
          session = current?.status === CHECKOUT_PENDING && current.creemCheckoutId
            ? await requestCreemSession(config, current)
            : null;
        }
      }
      if (session?.status === 'completed' || session?.status === 'processing') return redirect(creemOrderReturnUrl(config, id));
      if (session?.status === 'expired') return checkoutError('此付款链接已过期。请返回点数充值重新下单。', 409);
      const location = session && creemSessionUrl(session, order.creemProductId);
      if (location) return redirect(location);
    } catch {
      console.error('[checkout] Unable to open the Creem session', { orderId: id });
    }
    return checkoutError('暂时无法打开 Creem，请回到安全收银台重试。', 502);
  }

  const channel = orderCheckoutChannel(order, {});
  if (!channel || channel.kind !== 'hosted') {
    return Response.json({ error: '此订单的 Creem 付款入口不可用。' }, { status: 404, headers });
  }

  const session = await openCreemCheckout(channel.url);
  if (!session) {
    return Response.json({ error: '暂时无法打开 Creem，请回到安全收银台重试。' }, { status: 502, headers });
  }
  return redirect(session);
}
