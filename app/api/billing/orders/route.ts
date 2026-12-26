import { expireUnpaidOrders } from '@/lib/expire-orders';
import { CHECKOUT_EXPIRED } from '@/lib/order-expiration';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentUser } from '@/lib/auth';
import { getOrCreateAppSetting } from '@/lib/billing';
import { CHECKOUT_HEADERS, CHECKOUT_PENDING, checkoutChannel, checkoutOrderSelect } from '@/lib/checkout';
import { getCreemConfig } from '@/lib/creem';
import { ensureRuntimeSchema } from '@/lib/db-bootstrap';
import { prisma } from '@/lib/prisma';
import { CHECKOUT_PAYMENT_METHODS, getProduct } from '@/lib/product-catalog';
import { sameOriginResponse } from '@/lib/request-security';

const inputSchema = z.object({
  productId: z.enum(['STARTER', 'PRO']),
  paymentMethod: z.enum(CHECKOUT_PAYMENT_METHODS),
  clientRequestId: z.string().uuid(),
}).strict();

export async function GET(request: NextRequest) {
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: '请先登录。' }, { status: 401, headers: CHECKOUT_HEADERS });
  await expireUnpaidOrders({ userId: user.id });
  const orders = await prisma.purchaseOrder.findMany({
    where: { userId: user.id }, orderBy: { createdAt: 'desc' }, take: 20, select: checkoutOrderSelect,
  });
  return NextResponse.json({ orders }, { headers: CHECKOUT_HEADERS });
}

export async function POST(request: NextRequest) {
  const originError = sameOriginResponse(request);
  if (originError) return originError;
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: '请登录后购买点数。' }, { status: 401 });
  const parsed = inputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: '套餐或付款方式无效，请刷新后重试。' }, { status: 400 });
  const { productId, paymentMethod, clientRequestId } = parsed.data;
  await ensureRuntimeSchema();
  const setting = await getOrCreateAppSetting();
  const channel = checkoutChannel(productId, paymentMethod, setting);
  const creemConfig = paymentMethod === 'creem' && channel?.kind === 'hosted' ? getCreemConfig() : null;
  const creemProductId = creemConfig && channel?.kind === 'hosted' ? new URL(channel.url).pathname.split('/').filter(Boolean).at(-1) : null;

  try {
    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`guanyu-order-create:${user.id}`}))`;
      await expireUnpaidOrders({ userId: user.id }, tx);
      const existing = await tx.purchaseOrder.findUnique({
        where: { userId_clientRequestId: { userId: user.id, clientRequestId } },
      });
      if (existing) {
        if (existing.status === CHECKOUT_EXPIRED) return { status: 409, code: 'ORDER_EXPIRED', error: '该订单已过期，请重新下单。' };
        return existing.productId === productId && existing.paymentMethod === paymentMethod
          ? { id: existing.id }
          : { status: 409, error: '订单请求与已保存的套餐不一致，请刷新后重试。' };
      }
      const pending = await tx.purchaseOrder.findFirst({
        where: { userId: user.id, productId, paymentMethod, status: CHECKOUT_PENDING },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      if (pending) return pending;
      if (!channel) return { status: 503, error: '该付款方式暂不可用，请选择其他方式。' };

      const [openCount, recentCount] = await Promise.all([
        tx.purchaseOrder.count({
          where: { userId: user.id, status: { in: [CHECKOUT_PENDING, 'pending', 'PENDING', 'PAYMENT_SUBMITTED', 'PAID'] } },
        }),
        tx.purchaseOrder.count({
          where: { userId: user.id, createdAt: { gte: new Date(Date.now() - 60_000) } },
        }),
      ]);
      if (openCount >= 3) return { status: 429, error: '已有多笔待处理订单，请先在我的订单中处理。' };
      if (recentCount >= 2) return { status: 429, error: '创建订单过于频繁，请稍后重试。' };

      const product = getProduct(productId, paymentMethod);
      return tx.purchaseOrder.create({
        data: {
          productId: product.productId,
          packageType: product.packageType,
          packageName: product.packageName,
          amountCents: product.amountCents,
          currency: product.currency,
          points: product.points,
          proAccessDays: product.proAccessDays,
          status: CHECKOUT_PENDING,
          userId: user.id,
          paymentMethod,
          paymentProvider: paymentMethod === 'creem' ? 'creem' : 'alipay',
          creemProductId,
          creemCheckoutMode: creemProductId ? creemConfig?.mode : null,
          clientRequestId,
        },
        select: { id: true },
      });
    });
    if ('error' in result) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status, headers: CHECKOUT_HEADERS });
    return NextResponse.json({ id: result.id }, { headers: CHECKOUT_HEADERS });
  } catch {
    return NextResponse.json({ error: '创建订单失败，请稍后重试。' }, { status: 503, headers: CHECKOUT_HEADERS });
  }
}
