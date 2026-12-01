import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { Prisma } from '@/lib/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { assertValidPasswordInput, hashPassword } from '@/lib/password-core.mjs';
import { setSessionCookie } from '@/lib/session-cookie';
import { hasValidEmailCode, verifyEmailCodeTx } from '@/lib/captcha';
import { scheduleEmailDelivery, queueWelcomeEmail } from '@/lib/email';
import { grantSignupBonusTx } from '@/lib/billing';
import { AccessError, emailSchema, guardAccountRequest, readAccessJson, reserveAccessAttempt } from '@/lib/access';
import { requireClientIp } from '@/lib/rate-limit';
import { displayNameSchema } from '@/lib/profile';

const registrationSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(1024),
  name: displayNameSchema.refine(Boolean),
  confirmPassword: z.string().max(1024).optional(),
  emailCode: z.string().trim().regex(/^\d{6}$/).or(z.literal('')).optional(),
});

const DUPLICATE_EMAIL = '注册信息无法完成，请重新尝试或直接登录。';
const INVALID_CODE = '邮箱验证码错误或已过期，请重新获取。';

function errorResponse(message: string, wantsJson: boolean, status = 400) {
  if (wantsJson) return NextResponse.json({ error: message }, { status });
  return NextResponse.redirect(
    new URL(`/register?error=${encodeURIComponent(message)}`, process.env.NEXTAUTH_URL || 'http://localhost:3000'),
    303,
  );
}

export async function POST(request: NextRequest) {
  const wantsJson = request.headers.get('content-type')?.includes('application/json') ?? false;
  try {
    guardAccountRequest(request);
    const body = wantsJson ? await readAccessJson(request) : Object.fromEntries(await request.formData());
    const registration = registrationSchema.safeParse(body);
    if (!registration.success) {
      return errorResponse('请填写有效的邮箱、密码和昵称。昵称最多 60 个字符。', wantsJson);
    }
    const { email, password, name, confirmPassword, emailCode } = registration.data;
    try {
      assertValidPasswordInput(password);
    } catch (error) {
      return errorResponse((error as Error).message, wantsJson);
    }
    if (confirmPassword !== undefined && password !== confirmPassword) {
      return errorResponse('两次输入的密码不一致。', wantsJson);
    }

    await reserveAccessAttempt('register', requireClientIp(request), 10);
    if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
      return errorResponse(DUPLICATE_EMAIL, wantsJson);
    }
    if (emailCode && !await hasValidEmailCode(email, emailCode, 'register_email')) {
      return errorResponse(INVALID_CODE, wantsJson);
    }

    const passwordHash = await hashPassword(password);
    const user = await prisma.$transaction(async tx => {
      if (emailCode && !await verifyEmailCodeTx(tx, email, emailCode, 'register_email')) return null;
      const created = await tx.user.create({
        data: {
          email,
          name,
          password: passwordHash,
          emailVerified: Boolean(emailCode),
          settings: {
            create: {
              defaultModelName: process.env.OPENAI_MODEL_DEFAULT || 'gpt-4o',
              llmBaseUrl: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
            },
          },
        },
      });
      if (created.emailVerified) {
        await grantSignupBonusTx(tx, created.id);
        await queueWelcomeEmail(tx, created.email);
      }
      return created;
    });

    if (!user) return errorResponse(INVALID_CODE, wantsJson);

    const response = wantsJson
      ? NextResponse.json({ ok: true, url: '/account' })
      : NextResponse.redirect(new URL('/account', process.env.NEXTAUTH_URL || 'http://localhost:3000'), 303);
    await setSessionCookie(response, user);
    if (user.emailVerified) scheduleEmailDelivery();
    return response;
  } catch (error) {
    if (error instanceof AccessError) return errorResponse(error.message, wantsJson, error.status);
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return errorResponse(DUPLICATE_EMAIL, wantsJson);
    }
    console.error('[registration]', error instanceof Error ? error.name : 'unknown');
    return errorResponse('注册失败，请稍后重试。', wantsJson, 500);
  }
}
