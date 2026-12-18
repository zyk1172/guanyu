import { CreemPaymentMismatch, fulfillOrder } from '@/lib/billing';
import { getCreemMode, getCreemWebhookSecret, parseCreemPayment, verifyCreemSignature } from '@/lib/creem';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  const secret = getCreemWebhookSecret();
  if (!secret) return new Response(null, { status: 503 });
  const signature = request.headers.get('creem-signature') || '';
  if (!/^[a-f0-9]{64}$/i.test(signature)) return new Response(null, { status: 401 });

  const body = Buffer.from(await request.arrayBuffer());
  if (!verifyCreemSignature(body, signature, secret)) return new Response(null, { status: 401 });

  let payload: unknown;
  try {
    payload = JSON.parse(body.toString('utf8'));
  } catch {
    return new Response(null, { status: 400 });
  }

  const result = parseCreemPayment(payload, getCreemMode());
  if (result.kind === 'ignored') return new Response(null, { status: 200 });
  if (result.kind === 'invalid') return new Response(null, { status: 422 });
  const { payment } = result;
  const orderId = payment.metadata.guanyu_order_id;
  try {
    await fulfillOrder(orderId, 'Creem 自动确认付款', payment);
    return new Response(null, { status: 200 });
  } catch (error) {
    const mismatch = error instanceof CreemPaymentMismatch
      || (error && typeof error === 'object' && 'code' in error && error.code === 'P2002');
    console.error('[creem-webhook] Payment fulfillment failed', { orderId, eventId: payment.eventId, mismatch });
    return new Response(null, { status: mismatch ? 422 : 503 });
  }
}
