import { NextResponse } from 'next/server';
import { accessError, reserveAccessAttempt } from '@/lib/access';
import { authenticateNewsPush } from '@/lib/news-push-settings';
import { readPushBody, storeNewsPush } from '@/lib/news-push';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function POST(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  try {
    const { provider } = await params;
    const authorized = await authenticateNewsPush(provider, request.headers.get('authorization'));
    await reserveAccessAttempt('news-push', authorized, 30, 10 * 60_000);
    const body = await readPushBody(request);
    const result = await storeNewsPush(authorized, body);
    return NextResponse.json(result, { status: result.accepted ? 201 : 200 });
  } catch (error) {
    return accessError(error);
  }
}
