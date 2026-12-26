import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { encode } from 'next-auth/jwt';
import { POST as createOrder } from '../app/api/billing/orders/route';
import { GET as readOrder, PATCH as updateOrder } from '../app/api/billing/orders/[id]/route';
import { GET as openCreem } from '../app/api/billing/orders/[id]/creem/route';
import { POST as webhook } from '../app/api/billing/webhooks/creem/route';
import { prisma } from '../lib/prisma';

const site = 'http://localhost:3000';
const secret = 'creem-webhook-smoke-only';
const starterId = 'prod_FixtureStarter';
const proId = 'prod_FixturePro';
const suffix = randomUUID().replace(/-/g, '');

process.env.NEXTAUTH_URL = site;
process.env.CREEM_TEST_MODE = 'true';
process.env.CREEM_API_KEY = 'creem-test-smoke-only';
process.env.CREEM_WEBHOOK_SECRET = secret;
process.env.CREEM_STARTER_CREDITS_URL = 'https://www.creem.io/test/payment/' + starterId;
process.env.CREEM_PRO_CREDITS_URL = 'https://www.creem.io/test/payment/' + proId;

async function main() {
  const user = await prisma.user.create({ data: { email: 'creem-' + suffix + '@example.com', password: 'unused-smoke-fixture' } });
  const originalFetch = globalThis.fetch;
  try {
    const token = await encode({ secret: process.env.NEXTAUTH_SECRET!, token: { id: user.id, sessionVersion: user.sessionVersion } });
    const request = (path: string, method = 'GET', body?: Record<string, unknown>) => new NextRequest(site + path, {
      method, headers: { origin: site, cookie: 'next-auth.session-token=' + token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });

    type Session = { id: string; product: string; mode: string; status: string; request_id: string; metadata: unknown; checkout_url: string };
    const sessions = new Map<string, Session>();
    let productPriceWrong = true;
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin, 'https://test-api.creem.io');
      assert.equal(new Headers(init?.headers).get('x-api-key'), process.env.CREEM_API_KEY);
      if (url.pathname === '/v1/products') {
        const product = url.searchParams.get('product_id');
        return Response.json({
          id: product, price: productPriceWrong ? 1 : product === proId ? 899 : 399,
          currency: 'USD', mode: 'test', billing_type: 'onetime', tax_mode: 'exclusive', status: 'active',
        });
      }
      assert.equal(url.pathname, '/v1/checkouts');
      if (init?.method === 'GET') {
        return Response.json(sessions.get(url.searchParams.get('checkout_id') || ''));
      }
      const body = JSON.parse(String(init?.body));
      assert.equal(body.units, 1);
      assert.equal(body.request_id, 'guanyu_' + body.metadata.guanyu_order_id);
      assert.equal(body.success_url, site + '/checkout/' + body.metadata.guanyu_order_id + '?creem_return=1');
      const id = 'ch_' + suffix + (sessions.size + 1);
      const session = {
        id, product: body.product_id, mode: 'test', status: 'pending', request_id: body.request_id,
        metadata: body.metadata, checkout_url: 'https://creem.io/test/checkout/' + body.product_id + '/' + id,
      };
      sessions.set(id, session);
      return Response.json(session);
    };

    async function create(productId: 'STARTER' | 'PRO') {
      const result = await createOrder(request('/api/billing/orders', 'POST', { productId, paymentMethod: 'creem', clientRequestId: randomUUID() }));
      assert.equal(result.status, 200);
      const { id } = await result.json() as { id: string };
      const context = { params: Promise.resolve({ id }) };
      const path = '/api/billing/orders/' + id;
      return {
        id,
        open: () => openCreem(request(path + '/creem'), context),
        read: () => readOrder(request(path), context),
        update: (action: Record<string, unknown>) => updateOrder(request(path, 'PATCH', action), context),
      };
    }

    function paid(localId: string, session: string, product: string, amount: number) {
      return {
        id: 'evt_' + suffix + amount,
        eventType: 'checkout.completed',
        object: {
          id: session,
          mode: 'test',
          status: 'completed',
          units: 1,
          request_id: 'guanyu_' + localId,
          metadata: { guanyu_order_id: localId },
          order: {
            id: 'ord_' + suffix + amount,
            status: 'paid', type: 'onetime', product, currency: 'USD', amount, sub_total: amount,
            tax_amount: 80, amount_due: amount + 80, amount_paid: amount + 80,
            fx_currency: 'EUR', fx_amount_paid: 420,
          },
        },
      };
    }

    function send(event: object, signed = true) {
      const body = JSON.stringify(event);
      const signature = createHmac('sha256', signed ? secret : 'different').update(body).digest('hex');
      return webhook(new Request(site + '/api/billing/webhooks/creem', {
        method: 'POST', headers: { 'creem-signature': signature }, body,
      }));
    }

    const starter = await create('STARTER');
    const pending = await (await starter.read()).json();
    assert.equal(pending.automaticPayment, true);
    assert.equal(pending.order.creemProductId, undefined);
    assert.equal((await starter.update({ action: 'submitPayment', reference: 'ord_Unverified123' })).status, 409);
    assert.equal((await starter.open()).status, 502);
    assert.equal(sessions.size, 0, 'An incorrect catalog price must never open a payment link');
    productPriceWrong = false;

    const links = await Promise.all([starter.open(), starter.open()]);
    const starterCheckout = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: starter.id } });
    assert.ok(starterCheckout.creemCheckoutId);
    const expectedLocation = 'https://www.creem.io/test/checkout/' + starterId + '/' + starterCheckout.creemCheckoutId;
    for (const link of links) {
      assert.equal(link.status, 303);
      assert.equal(link.headers.get('location'), expectedLocation);
    }
    assert.equal((await starter.open()).headers.get('location'), expectedLocation);

    const starterPaid = paid(starter.id, starterCheckout.creemCheckoutId, starterId, 399);
    const attempt = structuredClone(starterPaid);
    attempt.object.order.amount_paid--;
    assert.equal((await send(starterPaid, false)).status, 401);
    assert.equal((await send(attempt)).status, 422);
    const wrongProduct = structuredClone(starterPaid);
    wrongProduct.object.order.product = proId;
    assert.equal((await send(wrongProduct)).status, 422);
    const wrongSession = structuredClone(starterPaid);
    wrongSession.object.id = 'ch_AnotherSession';
    assert.equal((await send(wrongSession)).status, 422);
    const wrongMode = structuredClone(starterPaid);
    wrongMode.object.mode = 'prod';
    assert.equal((await send(wrongMode)).status, 422);
    assert.equal(await prisma.pointTransaction.count({ where: { orderId: starter.id } }), 0);

    const starterDeliveries = await Promise.all([send(starterPaid), send(starterPaid), send({ ...starterPaid, id: 'evt_Duplicate' + suffix })]);
    assert.ok(starterDeliveries.every(response => response.status === 200));
    const starterDone = await (await starter.read()).json();
    assert.equal(starterDone.order.status, 'FULFILLED');
    assert.equal(starterDone.channel, null);
    assert.equal(starterDone.order.providerTransactionId, undefined);
    assert.deepEqual((await prisma.pointTransaction.findMany({ where: { orderId: starter.id } })).map(row => row.deltaCents), [3000]);

    const pro = await create('PRO');
    const proResponse = await pro.open();
    assert.equal(proResponse.status, 303);
    const proSession = (await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: pro.id } })).creemCheckoutId;
    assert.ok(proSession);
    const proPaid = paid(pro.id, proSession, proId, 899);
    const reusedReceipt = structuredClone(proPaid);
    reusedReceipt.object.order.id = starterPaid.object.order.id;
    assert.equal((await send(reusedReceipt)).status, 422);
    assert.equal(await prisma.pointTransaction.count({ where: { orderId: pro.id } }), 0);

    // Payment received after the local deadline is still fulfilled once.
    await prisma.purchaseOrder.update({
      where: { id: pro.id }, data: { createdAt: new Date(Date.now() - 10 * 60_000) },
    });
    assert.equal((await (await pro.read()).json()).order.status, 'EXPIRED');
    assert.equal((await pro.open()).status, 409);
    const before = Date.now();
    const proDeliveries = await Promise.all([send(proPaid), send(proPaid)]);
    assert.ok(proDeliveries.every(response => response.status === 200));
    const after = Date.now();
    const finalOrder = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: pro.id } });
    const finalUser = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    assert.equal(finalOrder.status, 'FULFILLED');
    assert.equal(finalOrder.providerTransactionId, 'creem:' + proPaid.object.order.id);
    assert.equal(finalOrder.webhookEventId, proPaid.id);
    assert.deepEqual((await prisma.pointTransaction.findMany({ where: { orderId: pro.id } })).map(row => row.deltaCents), [8000]);
    assert.equal(finalUser.creditBalanceCents, 11000);
    const duration = 30 * 24 * 60 * 60 * 1000;
    assert.ok(finalUser.proAccessExpiresAt && finalUser.proAccessExpiresAt.getTime() >= before + duration
      && finalUser.proAccessExpiresAt.getTime() <= after + duration);
    console.log('Creem checkout, payment verification, and idempotent fulfillment passed.');
  } finally {
    globalThis.fetch = originalFetch;
    await prisma.user.delete({ where: { id: user.id } });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
