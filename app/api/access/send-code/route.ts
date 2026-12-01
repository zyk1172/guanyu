import { NextResponse } from 'next/server';
import { z } from 'zod';
import { discardUnsentEmailCode, issueEmailVerificationCode, type EmailCodePurpose } from '@/lib/captcha';
import { sendTrackedEmail } from '@/lib/email';
import { prisma } from '@/lib/prisma';
import { requireClientIp } from '@/lib/rate-limit';
import { AccessError, accessError, emailSchema, guardAccountRequest, readAccessJson, requireAccount, reserveAccessAttempt } from '@/lib/access';

const inputSchema = z.object({
  email: emailSchema.optional(),
  purpose: z.enum(['access', 'current-email', 'new-email', 'verify-email']).default('access'),
});
const emailPurposes = {
  access: 'access_email',
  'current-email': 'login_email',
  'new-email': 'change_email',
  'verify-email': 'verify_account_email',
} satisfies Record<z.infer<typeof inputSchema>['purpose'], EmailCodePurpose>;
const acceptedMessage = '验证码请求已处理，验证码 10 分钟内有效。';

export async function POST(request: Request) {
  try {
    guardAccountRequest(request);
    const input = inputSchema.parse(await readAccessJson(request));
    const ip = requireClientIp(request);
    await reserveAccessAttempt('send-code', ip, 5);
    const user = input.purpose === 'access' ? null : await requireAccount(request);
    const email = input.purpose === 'current-email' || input.purpose === 'verify-email' ? user?.email : input.email;
    if (!email) throw new AccessError('请填写邮箱。');
    if (input.purpose === 'access') {
      const account = await prisma.user.findUnique({ where: { email }, select: { emailVerified: true, isBanned: true } });
      if (!account?.emailVerified || account.isBanned) return NextResponse.json({ ok: true, message: acceptedMessage });
    }
    if (input.purpose === 'current-email' && !user?.emailVerified) throw new AccessError('请先验证当前邮箱。');
    if (input.purpose === 'verify-email' && user?.emailVerified) throw new AccessError('当前邮箱已验证。');

    const purpose = emailPurposes[input.purpose];
    const key = input.purpose === 'new-email' || input.purpose === 'verify-email' ? `${user!.id}:${email}` : email;
    const { id, code } = await issueEmailVerificationCode(key, ip, purpose);
    const delivery = await sendTrackedEmail({
      category: 'access_code', to: email,
      subject: input.purpose === 'access' ? '观隅登录验证码' : '观隅账号安全验证码',
      text: `你的验证码是 ${code}，10 分钟内有效。请勿提供给他人。如果不是你本人操作，请忽略此邮件。`,
      html: `<p>你的观隅验证码是：</p><p style="font-size:28px;letter-spacing:6px"><strong>${code}</strong></p><p>10 分钟内有效，请勿提供给他人。如果不是你本人操作，请忽略此邮件。</p>`,
    });
    await discardUnsentEmailCode(id, delivery);
    if (!delivery.accepted && input.purpose !== 'access' && process.env.NODE_ENV === 'production') {
      throw new AccessError('邮件服务商暂未确认接收，请稍后重试。', 503);
    }
    return NextResponse.json({ ok: true, message: acceptedMessage });
  } catch (error) { return accessError(error); }
}
