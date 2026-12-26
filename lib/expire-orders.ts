import type { Prisma } from '@/lib/generated/prisma/client';
import { prisma } from './prisma';
import { CHECKOUT_EXPIRED, CHECKOUT_PENDING, CHECKOUT_WINDOW_MS } from './order-expiration';

export function expireUnpaidOrders(
  scope: { userId?: string; id?: string } = {},
  db: Pick<Prisma.TransactionClient, 'purchaseOrder'> = prisma,
  now = Date.now(),
) {
  // Legacy PENDING rows and submitted evidence may already represent a transfer.
  // The conditional update also protects concurrent webhook fulfillment.
  return db.purchaseOrder.updateMany({
    where: {
      ...scope, status: CHECKOUT_PENDING, paidAt: null, providerTransactionId: null,
      createdAt: { lte: new Date(now - CHECKOUT_WINDOW_MS) },
    },
    data: { status: CHECKOUT_EXPIRED },
  });
}
