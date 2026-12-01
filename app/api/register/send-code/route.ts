import { z } from 'zod';
import { NextResponse } from 'next/server';
import { AccessError, accessError, emailSchema, guardAccountRequest, readAccessJson, reserveAccessAttempt } from '@/lib/access';
import { exchangeRegistrationCaptcha, sendLegacyVerificationCode } from '@/lib/captcha';
import { prisma } from '@/lib/prisma';
import { requireClientIp } from '@/lib/rate-limit';
import { sendRegisterCodeEmail } from '@/lib/email';

const schema = z.object({
  email: emailSchema,
  captchaId: z.string().min(1).max(64),
  captchaAnswer: z.string().trim().min(1).max(32),
});

export async function POST(request: Request) {
  try {
    guardAccountRequest(request);
    const { email, captchaId, captchaAnswer } = schema.parse(await readAccessJson(request));
    const ip = requireClientIp(request);
    await reserveAccessAttempt('legacy-email-code', ip, 5);
    const captchaProof = await exchangeRegistrationCaptcha(email, ip, captchaId, captchaAnswer);
    if (!captchaProof) throw new AccessError('图形验证码错误或已过期，请刷新后重试。');

    const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (!existing) await sendLegacyVerificationCode(email, ip, 'register_email', sendRegisterCodeEmail);
    return NextResponse.json({ ok: true, captchaProof, message: '如果该邮箱可用于注册，验证码将在几分钟内发送。' });
  } catch (error) {
    return accessError(error);
  }
}
