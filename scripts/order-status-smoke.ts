import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { encode } from 'next-auth/jwt';
import { prisma } from '../lib/prisma';
import { fulfillOrder } from '../lib/billing';
import { GET, POST } from '../app/api/billing/orders/route';
import { GET as readOrder, PATCH } from '../app/api/billing/orders/[id]/route';
import { GET as redirectToCreem } from '../app/api/billing/orders/[id]/creem/route';
import { GET as readQr } from '../app/api/billing/orders/[id]/qr/route';
import { checkoutChannel, orderCheckoutChannel } from '../lib/checkout';

async function main() {
  const suffix = crypto.randomUUID();
  const owner = await prisma.user.create({ data: { email: `order-owner-${suffix}@example.com`, password: 'unused-smoke-fixture' } });
  const other = await prisma.user.create({ data: { email: `order-other-${suffix}@example.com`, password: 'unused-smoke-fixture' } });
  const originalCreemUrl = process.env.CREEM_PRO_CREDITS_URL;
  const originalCreemMode = process.env.CREEM_TEST_MODE;
  try {
    const earlier = new Date(Date.now() - 120_000);
    const token = await encode({ secret: process.env.NEXTAUTH_SECRET!, token: { id: owner.id, sessionVersion: owner.sessionVersion } });
    const request = (path: string, method = 'GET') => new NextRequest(`http://localhost${path}`, { method, headers: { origin: 'http://localhost', cookie: `next-auth.session-token=${token}`, 'Content-Type': 'application/json' }, ...(method === 'PATCH' ? { body: JSON.stringify({ action: 'cancel' }) } : {}) });
    const order = await prisma.purchaseOrder.create({ data: { userId: owner.id, points: 3, createdAt: earlier, adminNote: 'private fixture note' } });
    const foreign = await prisma.purchaseOrder.create({ data: { userId: other.id } });
    const paid = await prisma.purchaseOrder.create({ data: { userId: owner.id, status: 'PAID', createdAt: earlier } });
    const cancel = (id: string) => PATCH(request(`/api/billing/orders/${id}`, 'PATCH'), { params: Promise.resolve({ id }) });
    const crossSite = request(`/api/billing/orders/${order.id}`, 'PATCH');
    crossSite.headers.set('origin', 'https://unrelated.example');
    assert.equal((await PATCH(crossSite, { params: Promise.resolve({ id: order.id }) })).status, 403);
    assert.equal((await cancel(foreign.id)).status, 404);
    assert.equal((await cancel(paid.id)).status, 409);
    assert.equal((await cancel(order.id)).status, 200);
    assert.equal((await cancel(order.id)).status, 200);
    assert.equal(await prisma.pointTransaction.count({ where: { userId: owner.id } }), 0);
    const list = await GET(request('/api/billing/orders'));
    const json = await list.json();
    assert.ok(json.orders.every((entry: { id: string }) => entry.id !== foreign.id));
    assert.ok(!JSON.stringify(json).includes('adminNote'));
    const raceOrder = await prisma.purchaseOrder.create({ data: { userId: owner.id, points: 3, createdAt: earlier } });
    await Promise.allSettled([cancel(raceOrder.id), fulfillOrder(raceOrder.id)]);
    const final = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: raceOrder.id } });
    const ledger = await prisma.pointTransaction.findMany({ where: { orderId: raceOrder.id } });
    if (final.status === 'CANCELLED') assert.equal(ledger.length, 0);
    else { assert.equal(final.status, 'FULFILLED'); assert.equal(ledger.length, 1); assert.equal(ledger[0].deltaCents, 300); assert.equal((await cancel(raceOrder.id)).status, 409); }
    const creemProductUrl = 'https://www.creem.io/payment/prod_FixturePro123';
    process.env.CREEM_TEST_MODE = 'false';
    for (const url of [
      '',
      'https://www.creem.io.example/payment/prod_FixturePro123',
      'https://www.creem.io/redirect?to=https://example.com',
      'https://www.creem.io/payment/prod_FixturePro123?discount_code=OTHER',
      'https://www.creem.io/test/payment/prod_FixturePro123',
    ]) {
      process.env.CREEM_PRO_CREDITS_URL = url;
      assert.equal(checkoutChannel('PRO', 'creem', {}), null);
    }
    process.env.CREEM_TEST_MODE = 'true';
    assert.equal(checkoutChannel('PRO', 'creem', {})?.kind, 'hosted');
    process.env.CREEM_PRO_CREDITS_URL = creemProductUrl;
    assert.equal(checkoutChannel('PRO', 'creem', {}), null);
    process.env.CREEM_TEST_MODE = 'false';
    assert.deepEqual(checkoutChannel('PRO', 'creem', {}), { kind: 'hosted', url: creemProductUrl });

    const input = { productId: 'PRO', paymentMethod: 'alipay_qr', clientRequestId: crypto.randomUUID() };
    const create = (body: unknown = input) => POST(new NextRequest('http://localhost/api/billing/orders', {
      method: 'POST', headers: request('/api/billing/orders').headers, body: JSON.stringify(body),
    }));
    assert.equal((await create({ ...input, amountCents: 1 })).status, 400);
    const [firstResponse, secondResponse] = await Promise.all([create(), create()]);
    assert.equal(firstResponse.status, 200);
    assert.equal(secondResponse.status, 200);
    const { id } = await firstResponse.json();
    assert.equal((await secondResponse.json()).id, id);
    const context = { params: Promise.resolve({ id }) };
    const endpoint = `/api/billing/orders/${id}`;
    const orderResponse = await readOrder(request(endpoint), context);
    const checkout = await orderResponse.json();
    assert.equal(checkout.order.amountCents, 5990);
    assert.equal(checkout.order.status, 'CHECKOUT_PENDING');
    assert.deepEqual(checkout.channel, { kind: 'qr' });
    assert.match(orderResponse.headers.get('cache-control')!, /private, no-store/);
    await assert.rejects(fulfillOrder(id));
    const foreignToken = await encode({ secret: process.env.NEXTAUTH_SECRET!, token: { id: other.id, sessionVersion: other.sessionVersion } });
    const foreignRequest = new NextRequest(`http://localhost${endpoint}`, { headers: { cookie: `next-auth.session-token=${foreignToken}` } });
    assert.equal((await readOrder(foreignRequest, context)).status, 404);
    assert.equal((await readQr(foreignRequest, context)).status, 404);
    assert.equal((await readQr(new NextRequest(`http://localhost${endpoint}/qr`), context)).status, 401);
    assert.equal((await readQr(request(`${endpoint}/qr`), context)).headers.get('content-type'), 'image/jpeg');
    assert.equal((await cancel(id)).status, 200);
    assert.equal((await readQr(request(`${endpoint}/qr`), context)).status, 404);
    assert.equal((await create({ ...input, paymentMethod: 'paypal_qr' })).status, 400);

    const creemOrder = await create({ ...input, paymentMethod: 'creem', clientRequestId: crypto.randomUUID() });
    assert.equal(creemOrder.status, 200);
    const { id: creemId } = await creemOrder.json();
    const creemContext = { params: Promise.resolve({ id: creemId }) };
    const creemCheckout = await (await readOrder(request(`/api/billing/orders/${creemId}`), creemContext)).json();
    assert.equal(creemCheckout.order.amountCents, 899);
    assert.equal(creemCheckout.order.currency, 'USD');
    assert.equal(creemCheckout.order.paymentMethod, 'creem');
    const creemEndpoint = `/api/billing/orders/${creemId}/creem`;
    assert.deepEqual(creemCheckout.channel, { kind: 'hosted', url: creemEndpoint });
    assert.equal((await redirectToCreem(new NextRequest(`http://localhost${creemEndpoint}`), creemContext)).status, 401);
    assert.equal((await redirectToCreem(new NextRequest(`http://localhost${creemEndpoint}`, { headers: foreignRequest.headers }), creemContext)).status, 404);
    const originalFetch = globalThis.fetch;
    const sessionPath = '/checkout/prod_FixturePro123/ch_Example123';
    const setCreemRedirect = (location: string) => {
      globalThis.fetch = async (input, init) => {
        const hostedUrl = new URL(String(input));
        assert.equal(hostedUrl.origin + hostedUrl.pathname, creemProductUrl);
        assert.deepEqual([...hostedUrl.searchParams], [['metadata[guanyu_order_id]', creemId]]);
        assert.equal(init?.redirect, 'manual');
        assert.equal(init?.cache, 'no-store');
        return new Response(null, { status: 307, headers: { Location: location } });
      };
    };
    try {
      for (const location of [sessionPath, `https://creem.io${sessionPath}?theme=dark`]) {
        setCreemRedirect(location);
        const response = await redirectToCreem(request(creemEndpoint), creemContext);
        assert.equal(response.status, 303);
        assert.equal(response.headers.get('location'), `https://www.creem.io${sessionPath}${location.includes('?') ? '?theme=dark' : ''}`);
        assert.equal(response.headers.get('cache-control'), 'private, no-store');
      }
      for (const location of [
        `https://creem.io.example${sessionPath}`,
        `http://www.creem.io${sessionPath}`,
        `/test${sessionPath}`,
        '/checkout/prod_Other/ch_Example123',
        '/payment/prod_FixturePro123',
      ]) {
        setCreemRedirect(location);
        const response = await redirectToCreem(request(creemEndpoint), creemContext);
        assert.equal(response.status, 502);
        assert.equal(response.headers.get('location'), null);
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.equal((await readQr(request(`/api/billing/orders/${creemId}/qr`), creemContext)).status, 404);
    assert.equal(orderCheckoutChannel({ ...creemCheckout.order, productId: 'PRO', amountCents: 1 }, {}), null);

    const legacy = await prisma.purchaseOrder.create({
      data: { userId: owner.id, status: 'CHECKOUT_PENDING', paymentMethod: 'paypal_qr', createdAt: earlier },
    });
    const legacyCheckout = await readOrder(request(`/api/billing/orders/${legacy.id}`), { params: Promise.resolve({ id: legacy.id }) });
    const legacyBody = await legacyCheckout.json();
    assert.equal(legacyBody.order.paymentMethod, 'paypal_qr');
    assert.equal(legacyBody.channel, null);
    // Move the checkout through its deadline without waiting ten minutes.
    const staleAt = new Date(Date.now() - 10 * 60_000);
    await prisma.purchaseOrder.update({ where: { id }, data: { status: 'CHECKOUT_PENDING', createdAt: staleAt } });
    await prisma.purchaseOrder.update({ where: { id: paid.id }, data: { createdAt: staleAt } });
    const expired = await (await readOrder(request(endpoint), context)).json();
    assert.equal(expired.order.status, 'EXPIRED');
    assert.equal(expired.channel, null);
    assert.equal((await readQr(request(endpoint + '/qr'), context)).status, 404);
    const afterDeadline = await (await GET(request('/api/billing/orders'))).json();
    assert.ok(afterDeadline.orders.some((item: { id: string; status: string }) => item.id === paid.id && item.status === 'PAID'));
    const repeated = await create();
    assert.equal(repeated.status, 409);
    assert.equal((await repeated.json()).code, 'ORDER_EXPIRED');
    assert.equal((await cancel(legacy.id)).status, 200);
    const replacement = await create({ ...input, clientRequestId: crypto.randomUUID() });
    assert.equal(replacement.status, 200);
    assert.notEqual((await replacement.json()).id, id, 'expired checkout does not prevent a new order');

    console.log('Order smoke passed: ownership, safe DTO, cancellation, idempotency, Creem links, historic PayPal, and concurrent fulfillment.');
  } finally {
    if (originalCreemUrl === undefined) delete process.env.CREEM_PRO_CREDITS_URL;
    else process.env.CREEM_PRO_CREDITS_URL = originalCreemUrl;
    if (originalCreemMode === undefined) delete process.env.CREEM_TEST_MODE;
    else process.env.CREEM_TEST_MODE = originalCreemMode;
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, other.id] } } });
    await prisma.$disconnect();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
