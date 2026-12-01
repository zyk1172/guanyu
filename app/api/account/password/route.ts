import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { ensureRuntimeSchema } from '@/lib/db-bootstrap';
import { scheduleEmailDelivery, queuePasswordChanged } from '@/lib/email';
import { assertValidPasswordInput, hashPassword, verifyPassword } from '@/lib/password-core.mjs';
import { prisma } from '@/lib/prisma';
import { reservePasswordChangeAttempt } from '@/lib/rate-limit';
import { assertSameOrigin, assertSecureAccountTransport } from '@/lib/request-security';
import { setSessionCookie } from '@/lib/session-cookie';

export async function PATCH(request: NextRequest) {
  try {
    assertSameOrigin(request);
    assertSecureAccountTransport(request);
    await ensureRuntimeSchema();
    const user = await getCurrentUser(request);
    if (!user) {
      return NextResponse.json({ error: '请登录后再修改密码。' }, { status: 401 });
    }
    const body = await request.json().catch(() => ({}));
    const currentPassword = String(body.currentPassword || '');
    const newPassword = String(body.newPassword || '');
    const confirmPassword = String(body.confirmPassword || '');
    if (!currentPassword || !newPassword || !confirmPassword) {
      return NextResponse.json({ error: '请完整填写当前密码和新密码。' }, { status: 400 });
    }
    try {
      assertValidPasswordInput(newPassword);
    } catch (error: any) {
      return NextResponse.json({ error: error?.message || '新密码长度不符合要求。' }, { status: 400 });
    }
    if (newPassword !== confirmPassword) {
      return NextResponse.json({ error: '两次输入的新密码不一致。' }, { status: 400 });
    }
    await reservePasswordChangeAttempt(user.id);
    const account = await prisma.user.findUnique({ where: { id: user.id } });
    if (!account || !(await verifyPassword(currentPassword, account.password)).valid) {
      return NextResponse.json({ error: '当前密码不正确。' }, { status: 400 });
    }
    const updated = await prisma.$transaction(async (tx) => {
      const nextUser = await tx.user.update({
        where: { id: user.id },
        data: {
          password: await hashPassword(newPassword),
          sessionVersion: { increment: 1 },
        },
      });
      await tx.extensionSession.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (nextUser.emailVerified) await queuePasswordChanged(tx, { userId: nextUser.id, email: nextUser.email });
      return nextUser;
    });
    if (updated.emailVerified) scheduleEmailDelivery();
    const response = NextResponse.json({ ok: true, message: '密码已修改。' });
    await setSessionCookie(response, updated);
    return response;
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : '密码修改失败，请稍后重试。' }, { status: 500 });
  }
}
