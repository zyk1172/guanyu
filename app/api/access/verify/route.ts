import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { verifyEmailCode } from '@/lib/captcha';
import { setSessionCookie } from '@/lib/session-cookie';
import { requireClientIp } from '@/lib/rate-limit';
import { AccessError, accessError, emailSchema, guardAccountRequest, readAccessJson, reserveAccessAttempt } from '@/lib/access';

const schema = z.object({ email: emailSchema, code: z.string().regex(/^\d{6}$/) });
export async function POST(request: Request) {
  try {
    guardAccountRequest(request);
    const { email, code } = schema.parse(await readAccessJson(request));
    await reserveAccessAttempt('verify-code', requireClientIp(request), 20);
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user?.emailVerified || user.isBanned || !await verifyEmailCode(email, code, 'access_email')) {
      throw new AccessError('验证码错误、已过期，或账号暂不可用。', 401);
    }
    const response = NextResponse.json({ ok: true, url: '/' });
    await setSessionCookie(response, user);
    return response;
  } catch (error) { return accessError(error); }
}
