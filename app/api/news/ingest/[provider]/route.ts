import { NextResponse } from 'next/server';
import { accessError, reserveAccessAttempt } from '@/lib/access';
import { authenticateNewsPush, readPushBody, storeNewsPush } from '@/lib/news-push';

export const runtime = 'nodejs';

export async function POST(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  try {
    const { provider } = await params;
    const authorized = authenticateNewsPush(provider, request.headers.get('authorization'));
    await reserveAccessAttempt('news-push', authorized.provider, 30, 10 * 60_000);
    const body = await readPushBody(request);
    const accepted = await storeNewsPush(authorized.provider, authorized.hosts, body);
    return NextResponse.json({ accepted, duplicate: !accepted }, { status: accepted ? 201 : 200 });
  } catch (error) {
    return accessError(error);
  }
}
