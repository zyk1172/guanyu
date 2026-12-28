import { NextResponse } from 'next/server';
import { z } from 'zod';
import { AccessError, accessError, guardAccountRequest, readAccessJson, requireAccount } from '@/lib/access';
import { getSuperAdminStatus } from '@/lib/admin';
import { NEWS_PUSH_PROVIDERS, setNewsPushToken } from '@/lib/news-push-settings';

const settingsSchema = z.object({
  provider: z.enum(NEWS_PUSH_PROVIDERS),
  token: z.string().trim().min(32).max(256).regex(/^[!-~]+$/).nullable(),
}).strict();

export async function PATCH(request: Request) {
  try {
    guardAccountRequest(request);
    const user = await requireAccount(request);
    if (!await getSuperAdminStatus(user.id)) throw new AccessError('仅超级管理员可管理新闻推送密钥。', 403);
    const { provider, token } = settingsSchema.parse(await readAccessJson(request));
    const state = await setNewsPushToken(provider, token);
    return NextResponse.json(state, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return accessError(error);
  }
}
