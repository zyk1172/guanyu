import { NextResponse } from 'next/server';
import { generateAuthenticationOptions } from '@simplewebauthn/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { accessError, guardAccountRequest, readAccessJson, requireAccount, requireRecentAuth, reserveAccessAttempt, AccessError } from '@/lib/access';
import { assertPasskeyOrigin, issuePasskeyChallenge, passkeyRelyingParty, registrationOptions } from '@/lib/passkeys';
import { requireClientIp } from '@/lib/rate-limit';

const schema = z.object({ mode: z.enum(['register', 'login', 'enroll-auth']), password: z.string().max(1024).optional(), emailCode: z.string().max(6).optional() });
export async function POST(request: Request) {
  try {
    guardAccountRequest(request);
    assertPasskeyOrigin(request);
    const input = schema.parse(await readAccessJson(request));
    await reserveAccessAttempt('passkey-options', requireClientIp(request), 30);
    const { rpID } = passkeyRelyingParty();
    if (input.mode === 'login') {
      const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
      const response = NextResponse.json(options);
      await issuePasskeyChallenge(response, options.challenge, 'login');
      return response;
    }
    const user = await requireAccount(request);
    await reserveAccessAttempt('passkey-enroll', user.id, 10);
    if (input.mode === 'enroll-auth') {
      const keys = await prisma.passkey.findMany({
        where: { userId: user.id }, select: { credentialId: true, transports: true },
      });
      if (!keys.length) throw new AccessError('此账号还没有已注册的通行密钥，请使用邮箱验证码或当前密码。', 409, 'NO_EXISTING_PASSKEY');
      if (keys.length >= 10) throw new AccessError('最多可添加 10 个通行密钥，请先移除不再使用的密钥。');
      const options = await generateAuthenticationOptions({
        rpID, userVerification: 'required',
        allowCredentials: keys.map(key => ({ id: key.credentialId, transports: key.transports })),
      });
      const response = NextResponse.json(options);
      await issuePasskeyChallenge(response, options.challenge, 'enroll-auth', user);
      return response;
    }
    await requireRecentAuth(user, input);
    return await registrationOptions(user);
  } catch (error) { return accessError(error); }
}
