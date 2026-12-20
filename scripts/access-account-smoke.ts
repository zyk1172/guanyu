import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { encode } from 'next-auth/jwt';
import { prisma } from '../lib/prisma';
import { createEmailVerificationCode, exchangeRegistrationCaptcha } from '../lib/captcha';
import { privacyHmacHash } from '../lib/privacy-hash';
import { setSessionCookie } from '../lib/session-cookie';
import { consumePasskeyChallenge, issuePasskeyChallenge, passkeyRelyingParty } from '../lib/passkeys';
import { POST as register } from '../app/api/register/route';
import { POST as passwordLogin } from '../app/api/login/route';
import { POST as emailLogin } from '../app/api/login/email-code/route';
import { POST as resetPassword } from '../app/api/password/reset/route';
import { POST as sendAccessCode } from '../app/api/access/send-code/route';
import { POST as verifyEmail, PATCH as email } from '../app/api/account/email/route';
import { POST as access } from '../app/api/access/verify/route';
import { PATCH as profile } from '../app/api/account/profile/route';
import { DELETE as removeKey } from '../app/api/account/passkeys/route';
import { POST as options } from '../app/api/passkeys/options/route';
import { POST as verify } from '../app/api/passkeys/verify/route';
import { POST as traffic } from '../app/api/traffic/route';
import { GET as stats } from '../app/api/admin/traffic/route';

const base = process.env.NEXTAUTH_URL || 'http://localhost:3000';
const suffix = crypto.randomUUID();
const ip = `2001:db8:${suffix.slice(0, 4)}:${suffix.slice(4, 8)}::1`;
process.env.TRUST_PROXY_HEADERS = 'true';
const address = `access-smoke-${suffix}@example.test`;
const otherAddress = `other-${suffix}@example.test`;
const registrationAddress = `register-${suffix}@example.test`;
const inlineAddress = `inline-${suffix}@example.test`;
const unknownAddress = `unknown-${suffix}@example.test`;
const users: string[] = [];
const eventId = crypto.randomUUID();
const req = (path: string, body?: unknown, cookie?: string, method = 'POST', extra: Record<string, string> = {}) => new NextRequest(new URL(path, base), { method, headers: { origin: new URL(base).origin, 'x-forwarded-for': ip, 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36', ...(cookie ? { cookie } : {}), ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const cookie = async (id: string, version = 1, recent = true) => {
  const response = NextResponse.json({});
  await setSessionCookie(response, { id, email: address, sessionVersion: version });
  if (recent) return response.cookies.getAll().map(item => `${item.name}=${item.value}`).join('; ');
  const value = await encode({ secret: process.env.NEXTAUTH_SECRET!, token: { id, sessionVersion: version } });
  return `next-auth.session-token=${value}`;
};

async function captchaFixture() {
  const captchaAnswer = 'AB2345';
  const record = await prisma.verificationCode.create({
    data: {
      email: `captcha:${suffix}`,
      purpose: 'register_captcha',
      codeHash: privacyHmacHash(captchaAnswer.toLowerCase()),
      ipHash: privacyHmacHash(ip),
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  return { captchaId: record.id, captchaAnswer };
}

try {
  const registration = { name: '  新读者  ', email: registrationAddress.toUpperCase(), password: 'test-password-123', confirmPassword: 'test-password-123' };
  for (const input of [{ ...registration, name: '   ' }, { ...registration, email: 'invalid' }, { ...registration, password: 'short' }, { ...registration, confirmPassword: undefined }, { ...registration, confirmPassword: 'different-password' }]) {
    assert.equal((await register(req('/api/register', input))).status, 400);
  }
  assert.equal((await register(req('/api/register', registration, undefined, 'POST', { origin: 'https://other.example' }))).status, 403);
  const missingCaptcha = await register(req('/api/register', registration));
  assert.equal(missingCaptcha.status, 400);
  assert.match((await missingCaptcha.json()).error, /图形验证码/);
  const captcha = await captchaFixture();
  const withCaptcha = { ...registration, ...captcha };
  assert.equal((await register(req('/api/register', { ...withCaptcha, captchaAnswer: 'WRONG!' }))).status, 400);
  assert.equal(await prisma.user.count({ where: { email: registrationAddress } }), 0);
  const signup = await register(req('/api/register', withCaptcha));
  assert.equal(signup.status, 200);
  const registered = await prisma.user.findUniqueOrThrow({ where: { email: registrationAddress } });
  users.push(registered.id);
  assert.equal(registered.name, '新读者');
  assert.equal(registered.emailVerified, false);
  assert.equal(registered.role, 'user');
  assert.equal(registered.signupBonusGrantedAt, null);
  assert.equal(await prisma.emailDelivery.count({ where: { recipient: registrationAddress } }), 0);
  const signupCookie = signup.cookies.getAll().map(item => `${item.name}=${item.value}`).join('; ');
  assert.equal((await profile(req('/api/account/profile', { name: registered.name, country: '', gender: '' }, signupCookie, 'PATCH'))).status, 200);
  assert.equal((await register(req('/api/register', withCaptcha))).status, 400);
  assert.equal((await register(req('/api/register', { ...withCaptcha, email: unknownAddress }))).status, 400);
  assert.equal((await passwordLogin(req('/api/login', registration))).status, 200);

  const accessCode = await createEmailVerificationCode(registrationAddress, suffix, 'access_email');
  assert.equal((await access(req('/api/access/verify', { email: registrationAddress, code: accessCode }))).status, 401);
  assert.equal((await sendAccessCode(req('/api/access/send-code', { email: registrationAddress }))).status, 200);
  assert.equal(await prisma.emailDelivery.count({ where: { recipient: registrationAddress } }), 0);
  const legacyCode = await createEmailVerificationCode(registrationAddress, suffix, 'login_email');
  assert.equal((await emailLogin(req('/api/login/email-code', { email: registrationAddress, code: legacyCode }))).status, 401);
  const resetCode = await createEmailVerificationCode(registrationAddress, suffix, 'password_reset');
  const reset = { email: registrationAddress, code: resetCode, password: 'new-test-password', confirmPassword: 'new-test-password' };
  assert.equal((await resetPassword(req('/api/password/reset', reset))).status, 400);
  const verificationCode = await createEmailVerificationCode(`${registered.id}:${registrationAddress}`, suffix, 'verify_account_email');
  const confirmEmail = (code: string, auth = signupCookie) => verifyEmail(req('/api/account/email', { code }, auth));
  assert.equal((await confirmEmail(verificationCode, '')).status, 401);
  const wrongCode = verificationCode === '000000' ? '111111' : '000000';
  assert.equal((await confirmEmail(wrongCode)).status, 400);
  assert.equal((await confirmEmail(verificationCode)).status, 200);
  assert.equal((await confirmEmail(verificationCode)).status, 200);
  const verified = await prisma.user.findUniqueOrThrow({ where: { id: registered.id } });
  assert.equal(verified.emailVerified, true);
  assert.ok(verified.signupBonusGrantedAt);
  assert.equal(await prisma.pointTransaction.count({ where: { userId: registered.id } }), 1);
  assert.equal(await prisma.emailDelivery.count({ where: { recipient: registrationAddress, category: 'welcome' } }), 1);
  const verifiedCode = await createEmailVerificationCode(registrationAddress, suffix, 'access_email');
  assert.equal((await access(req('/api/access/verify', { email: registrationAddress, code: verifiedCode }))).status, 200);
  assert.equal((await resetPassword(req('/api/password/reset', reset))).status, 200);
  assert.equal((await passwordLogin(req('/api/login', { ...registration, password: reset.password }))).status, 200);

  const inlineCode = await createEmailVerificationCode(inlineAddress, suffix, 'register_email');
  const inlineCaptcha = await captchaFixture();
  const captchaProof = await exchangeRegistrationCaptcha(inlineAddress, ip, inlineCaptcha.captchaId, inlineCaptcha.captchaAnswer);
  assert.ok(captchaProof);
  const inlineSignup = { ...registration, email: inlineAddress, captchaProof };
  assert.equal((await register(req('/api/register', { ...inlineSignup, email: unknownAddress }))).status, 400);
  assert.equal((await register(req('/api/register', inlineSignup, undefined, 'POST', { 'x-forwarded-for': '2001:db8::2' }))).status, 400);
  const wrongInlineCode = inlineCode === '000000' ? '111111' : '000000';
  assert.equal((await register(req('/api/register', { ...inlineSignup, emailCode: wrongInlineCode }))).status, 400);
  assert.equal(await prisma.user.count({ where: { email: inlineAddress } }), 0);
  assert.equal((await register(req('/api/register', { ...inlineSignup, emailCode: inlineCode }))).status, 200);
  const inlineAccount = await prisma.user.findUniqueOrThrow({ where: { email: inlineAddress } });
  users.push(inlineAccount.id);
  assert.equal(inlineAccount.emailVerified, true);
  const consumedProof = await prisma.verificationCode.findFirstOrThrow({
    where: { email: inlineAddress, purpose: 'registration_captcha_proof', codeHash: privacyHmacHash(captchaProof) },
  });
  assert.ok(consumedProof.consumedAt);
  assert.ok(inlineAccount.signupBonusGrantedAt);
  assert.equal(await prisma.pointTransaction.count({ where: { userId: inlineAccount.id } }), 1);

  const unknownCode = await createEmailVerificationCode(unknownAddress, suffix, 'access_email');
  assert.equal((await access(req('/api/access/verify', { email: unknownAddress, code: unknownCode }))).status, 401);
  assert.equal(await prisma.user.count({ where: { email: unknownAddress } }), 0);

  const user = await prisma.user.create({ data: { email: address, password: '!passwordless', emailVerified: true } });
  users.push(user.id);
  const code = await createEmailVerificationCode(address, suffix, 'access_email');
  const first = await access(req('/api/access/verify', { email: address, code }));
  assert.equal(first.status, 200);
  assert.equal((await first.json()).url, '/');
  assert.equal(user.role, 'user'); assert.equal(user.password, '!passwordless');
  assert.equal((await access(req('/api/access/verify', { email: address, code }))).status, 401);
  const before = await prisma.pointTransaction.count({ where: { userId: user.id } });
  const nextCode = await createEmailVerificationCode(address, suffix, 'access_email');
  assert.equal((await access(req('/api/access/verify', { email: address, code: nextCode }))).status, 200);
  assert.equal(await prisma.pointTransaction.count({ where: { userId: user.id } }), before, 'returning login must not re-grant bonus');
  const session = await cookie(user.id);
  assert.equal((await profile(req('/api/account/profile', { name: 'Smoke reader', gender: '', country: 'CN' }, session, 'PATCH'))).status, 200);
  assert.equal((await profile(req('/api/account/profile', { name: 'x', gender: '', country: '', role: 'super_admin' }, session, 'PATCH'))).status, 400);
  assert.equal((await profile(req('/api/account/profile', { name: '', gender: '', country: '' }, session, 'PATCH', { origin: 'https://evil.example' }))).status, 403);
  assert.equal((await profile(req('/api/account/profile', { name: '', gender: '', country: '' }, undefined, 'PATCH'))).status, 401);

  const other = await prisma.user.create({ data: { email: otherAddress, password: '!passwordless' } }); users.push(other.id);
  const key = await prisma.passkey.create({ data: { userId: other.id, credentialId: suffix, publicKey: new Uint8Array([1]), name: 'other key' } });
  assert.equal((await removeKey(req('/api/account/passkeys', { id: key.id }, session, 'DELETE'))).status, 404);
  assert.ok(await prisma.passkey.findUnique({ where: { id: key.id } }));
  assert.equal((await options(req('/api/passkeys/options', { mode: 'register' }, await cookie(user.id, 1, false)))).status, 403);
  const registrationOptions = await options(req('/api/passkeys/options', { mode: 'register' }, session));
  assert.equal(registrationOptions.status, 200);
  assert.equal((await registrationOptions.json()).authenticatorSelection.residentKey, 'required');
  const rp = passkeyRelyingParty(req('/verify', {}));
  assert.equal(rp.rpID, new URL(base).hostname);
  const originalSite = process.env.NEXT_PUBLIC_SITE_URL;
  const originalAuth = process.env.NEXTAUTH_URL;
  process.env.NEXT_PUBLIC_SITE_URL = 'https://guanyunews.top';
  process.env.NEXTAUTH_URL = 'https://guanyu-seven.vercel.app';
  try {
    const custom = new NextRequest('https://guanyunews.top/api/passkeys/options', {
      method: 'POST', headers: { origin: 'https://guanyunews.top' }, body: JSON.stringify({ mode: 'login' }),
    });
    const customOptions = await options(custom);
    assert.equal(customOptions.status, 200);
    assert.equal((await customOptions.json()).rpId, 'guanyunews.top');
    const secureCookie = customOptions.cookies.getAll().map(item => `${item.name}=${item.value}`).join('; ');
    assert.match(secureCookie, /^__Host-guanyu-passkey-login=/);
    assert.throws(() => passkeyRelyingParty(new Request('https://another.example', { headers: { origin: 'https://another.example' } })));
    const legacy = new NextRequest('https://guanyu-seven.vercel.app/api/passkeys/options', {
      method: 'POST', headers: { origin: 'https://guanyu-seven.vercel.app', cookie: secureCookie }, body: JSON.stringify({ mode: 'login' }),
    });
    assert.equal((await (await options(legacy)).json()).rpId, 'guanyu-seven.vercel.app');
    await assert.rejects(consumePasskeyChallenge(legacy, passkeyRelyingParty(legacy), 'login'));
    const sameOrigin = new NextRequest(custom.url, { headers: { origin: 'https://guanyunews.top', cookie: secureCookie } });
    assert.ok((await consumePasskeyChallenge(sameOrigin, passkeyRelyingParty(sameOrigin), 'login')).challenge);
  } finally {
    if (originalAuth === undefined) delete process.env.NEXTAUTH_URL;
    else process.env.NEXTAUTH_URL = originalAuth;
    if (originalSite === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
    else process.env.NEXT_PUBLIC_SITE_URL = originalSite;
  }
  const res = NextResponse.json({}); await issuePasskeyChallenge(res, rp, 'challenge', 'login');
  const challengeCookie = res.cookies.getAll().map(item => `${item.name}=${item.value}`).join('; ');
  const attempts = await Promise.allSettled([consumePasskeyChallenge(req('/verify', {}, challengeCookie), rp, 'login'), consumePasskeyChallenge(req('/verify', {}, challengeCookie), rp, 'login')]);
  assert.equal(attempts.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal((await verify(req('/api/passkeys/verify', { mode: 'login', response: { id: 'forged' } }))).status, 401);

  const event = { eventId, path: '/demo?email=private@example.test' };
  const view = await traffic(req('/api/traffic', event)); assert.equal(view.status, 204);
  const visitorCookie = view.cookies.getAll().map(item => `${item.name}=${item.value}`).join('; ');
  assert.equal((await traffic(req('/api/traffic', event, visitorCookie))).status, 204);
  assert.equal(await prisma.pageView.count({ where: { id: eventId } }), 1);
  assert.equal((await prisma.pageView.findUniqueOrThrow({ where: { id: eventId } })).path, '/demo');
  const ignored = crypto.randomUUID();
  await traffic(req('/api/traffic', { eventId: ignored, path: '/' }, visitorCookie, 'POST', { dnt: '1' }));
  await traffic(req('/api/traffic', { eventId: ignored, path: '/' }, visitorCookie, 'POST', { 'user-agent': 'Googlebot' }));
  await traffic(req('/api/traffic', { eventId: ignored, path: '/account' }, visitorCookie));
  assert.equal(await prisma.pageView.count({ where: { id: ignored } }), 0);
  assert.equal((await stats(req('/api/admin/traffic', undefined, session, 'GET'))).status, 403);
  assert.equal((await stats(req('/api/admin/traffic', undefined, undefined, 'GET'))).status, 401);

  const newAddress = `new-${suffix}@example.test`;
  const newCode = await createEmailVerificationCode(`${user.id}:${newAddress}`, suffix, 'change_email');
  assert.equal((await email(req('/api/account/email', { email: newAddress, code: '000000' }, session, 'PATCH'))).status, 400);
  assert.equal((await email(req('/api/account/email', { email: newAddress, code: newCode }, session, 'PATCH'))).status, 200);
  assert.equal((await profile(req('/api/account/profile', { name: '', gender: '', country: '' }, session, 'PATCH'))).status, 401);
  const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } }); assert.equal(after.email, newAddress); assert.equal(after.creditBalanceCents, user.creditBalanceCents);
  console.log('access/account smoke passed: required CAPTCHA/password signup/optional inline verification/verification after signup/password recovery/legacy login/replay/bonus/profile/origin/session/ownership/challenge/traffic/email change');
} finally {
  await prisma.pageView.deleteMany({ where: { id: eventId } });
  await prisma.emailDelivery.deleteMany({ where: { recipient: { in: [registrationAddress, inlineAddress] } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.verificationCode.deleteMany({ where: { OR: [{ email: { contains: suffix } }, { ipHash: privacyHmacHash(suffix) }, { email: { endsWith: privacyHmacHash(ip) } }] } });
  await prisma.$disconnect();
}
