import { getCurrentUser } from '@/lib/auth';
import { CHECKOUT_HEADERS, checkoutOrderSelect, openCreemCheckout, orderCheckoutChannel } from '@/lib/checkout';
import { prisma } from '@/lib/prisma';

const headers = { ...CHECKOUT_HEADERS, 'Referrer-Policy': 'no-referrer' };

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser(request);
  if (!user) return Response.json({ error: '请先登录。' }, { status: 401, headers });

  const { id } = await params;
  const order = id.length <= 100 && await prisma.purchaseOrder.findFirst({
    where: { id, userId: user.id, paymentMethod: 'creem' },
    select: { ...checkoutOrderSelect, productId: true },
  });
  const channel = order && orderCheckoutChannel(order, {});
  if (!channel || channel.kind !== 'hosted') {
    return Response.json({ error: '此订单的 Creem 付款入口不可用。' }, { status: 404, headers });
  }

  const session = await openCreemCheckout(channel.url);
  if (!session) {
    return Response.json({ error: '暂时无法打开 Creem，请回到安全收银台重试。' }, { status: 502, headers });
  }
  return new Response(null, { status: 303, headers: { ...headers, Location: session.href } });
}
