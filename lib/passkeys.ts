import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { privacyHmacHash } from '@/lib/privacy-hash';
import { AccessError } from '@/lib/access';
import { generateRegistrationOptions } from '@simplewebauthn/server';

export function passkeyRelyingParty() {
  // Never derive the RP or allowed origin from untrusted proxy/Host headers.
  const url = new URL(process.env.NEXTAUTH_URL || 'http://localhost:3000');
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {
    throw new AccessError('通行密钥需要 HTTPS，请联系管理员配置网站地址。', 503);
  }
  return { origin: url.origin, rpID: url.hostname };
}

export function assertPasskeyOrigin(request: Request) {
  const origin = request.headers.get('origin');
  if (origin && origin !== passkeyRelyingParty().origin) {
    throw new AccessError('请使用观隅的正式登录域名操作通行密钥。', 409, 'PASSKEY_ORIGIN_MISMATCH');
  }
}

type PasskeyMode = 'register' | 'login' | 'enroll-auth';

function cookieName(mode: PasskeyMode) {
  return `${passkeyRelyingParty().origin.startsWith('https:') ? '__Host-' : ''}guanyu-passkey-${mode}`;
}

export async function issuePasskeyChallenge(response: NextResponse, challenge: string, mode: PasskeyMode, user?: { id: string; sessionVersion: number }) {
  const token = crypto.randomBytes(32).toString('base64url');
  await prisma.passkeyChallenge.create({ data: {
    tokenHash: privacyHmacHash(token), challenge, purpose: mode,
    userId: user?.id, sessionVersion: user?.sessionVersion,
    expiresAt: new Date(Date.now() + 5 * 60_000),
  } });
  response.cookies.set(cookieName(mode), token, { httpOnly: true, secure: passkeyRelyingParty().origin.startsWith('https:'), sameSite: 'strict', path: '/', maxAge: 300 });
}

export async function consumePasskeyChallenge(request: NextRequest, mode: PasskeyMode) {
  const token = request.cookies.get(cookieName(mode))?.value;
  if (!token || token.length > 100) throw new AccessError('验证已过期，请重新操作。', 401);
  const tokenHash = privacyHmacHash(token);
  // DELETE RETURNING makes each browser-bound challenge usable exactly once,
  // including concurrent verification requests and invalid assertions.
  const records = await prisma.$queryRaw<Array<{ challenge: string; userId: string | null; sessionVersion: number | null }>>`
    DELETE FROM "PasskeyChallenge" WHERE "tokenHash" = ${tokenHash} AND "purpose" = ${mode}
    AND "expiresAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') RETURNING "challenge", "userId", "sessionVersion"`;
  if (!records[0]) throw new AccessError('验证已过期，请重新操作。', 401);
  return records[0];
}

export function clearPasskeyChallenge(response: NextResponse, mode: PasskeyMode) {
  response.cookies.set(cookieName(mode), '', { httpOnly: true, secure: passkeyRelyingParty().origin.startsWith('https:'), sameSite: 'strict', path: '/', maxAge: 0 });
}

export async function registrationOptions(user: { id: string; sessionVersion: number }) {
  const [account, credentials] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { email: true, name: true } }),
    prisma.passkey.findMany({ where: { userId: user.id }, select: { credentialId: true, transports: true } }),
  ]);
  if (credentials.length >= 10) throw new AccessError('最多可添加 10 个通行密钥，请先移除不再使用的密钥。');
  const { rpID } = passkeyRelyingParty();
  const options = await generateRegistrationOptions({
    rpName: '观隅 Guanyu', rpID, userName: account.email, userDisplayName: account.name || account.email,
    userID: new TextEncoder().encode(user.id), attestationType: 'none',
    excludeCredentials: credentials.map(key => ({ id: key.credentialId, transports: key.transports })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  const response = NextResponse.json(options);
  await issuePasskeyChallenge(response, options.challenge, 'register', user);
  return response;
}
