import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { verifyEmailCodeTx } from '@/lib/captcha';
import { setSessionCookie } from '@/lib/session-cookie';
import { scheduleEmailDelivery, queueTrackedEmail, queueWelcomeEmail } from '@/lib/email';
import { buildTransactionalEmail } from '@/lib/transactional-email-core.mjs';
import { grantSignupBonusTx } from '@/lib/billing';
import { AccessError, accessError, emailSchema, guardAccountRequest, readAccessJson, requireAccount, requireRecentAuth, reserveAccessAttempt } from '@/lib/access';

const verificationSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
  password: z.string().max(1024).optional(),
  emailCode: z.string().max(6).optional(),
});
const schema = verificationSchema.extend({ email: emailSchema });

export async function POST(request: Request) {
  try {
    guardAccountRequest(request);
    const user = await requireAccount(request);
    await reserveAccessAttempt('verify-account-email', user.id, 10);
    const input = verificationSchema.parse(await readAccessJson(request));
    await requireRecentAuth(user, input);
    const result = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT "id" FROM "User" WHERE "id" = ${user.id} FOR UPDATE`;
      const account = await tx.user.findUniqueOrThrow({ where: { id: user.id } });
      if (account.isBanned || account.sessionVersion !== user.sessionVersion || account.email !== user.email) {
        throw new AccessError('会话已变更，请重新登录。', 401);
      }
      if (account.emailVerified) return 'already-verified';
      if (!await verifyEmailCodeTx(tx, `${account.id}:${account.email}`, input.code, 'verify_account_email')) return 'invalid-code';
      await tx.user.update({ where: { id: user.id }, data: { emailVerified: true } });
      await grantSignupBonusTx(tx, user.id);
      await queueWelcomeEmail(tx, account.email);
      return 'verified';
    });
    if (result === 'invalid-code') throw new AccessError('邮箱验证码错误或已过期。');
    if (result === 'verified') scheduleEmailDelivery();
    return NextResponse.json({ ok: true });
  } catch (error) { return accessError(error); }
}

export async function PATCH(request: Request) {
  try {
    guardAccountRequest(request);
    const user = await requireAccount(request);
    await reserveAccessAttempt('change-email', user.id, 10);
    const input = schema.parse(await readAccessJson(request));
    if (input.email === user.email) throw new AccessError('请填写新的邮箱。');
    await requireRecentAuth(user, input);
    const updated = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT "id" FROM "User" WHERE "id" = ${user.id} FOR UPDATE`;
      const account = await tx.user.findUniqueOrThrow({ where: { id: user.id } });
      if (account.isBanned || account.sessionVersion !== user.sessionVersion || account.email !== user.email) throw new AccessError('会话已变更，请重新登录。', 401);
      if (!await verifyEmailCodeTx(tx, `${user.id}:${input.email}`, input.code, 'change_email')) return null;
      if (await tx.user.findUnique({ where: { email: input.email } })) return false;
      const result = await tx.user.update({ where: { id: user.id }, data: { email: input.email, emailVerified: true, sessionVersion: { increment: 1 } } });
      await tx.extensionSession.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
      if (!account.emailVerified) {
        await grantSignupBonusTx(tx, user.id);
        await queueWelcomeEmail(tx, result.email);
      } else {
        await queueTrackedEmail({
          category: 'security_notice',
          userId: user.id,
          to: user.email!,
          ...buildTransactionalEmail({
            subject: '观隅账号邮箱已修改',
            heading: '账号邮箱已修改',
            paragraphs: ['你的观隅账号邮箱已修改，其他设备已退出登录。若非本人操作，请立即联系管理员。'],
          }),
        }, tx);
      }
      return result;
    });
    if (updated === null) throw new AccessError('新邮箱验证码错误或已过期。');
    if (updated === false) throw new AccessError('该邮箱暂时无法使用，请更换邮箱。');
    const response = NextResponse.json({ ok: true, email: updated.email });
    await setSessionCookie(response, updated);
    scheduleEmailDelivery();
    return response;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') return accessError(new AccessError('该邮箱暂时无法使用，请更换邮箱。'));
    return accessError(error);
  }
}
