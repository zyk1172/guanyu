import { timingSafeEqual } from 'node:crypto';
import { AccessError } from './access';
import { prisma } from './prisma';
import { privacyHmacHash } from './privacy-hash';

export const NEWS_PUSH_PROVIDERS = ['muse', 'dot'] as const;
export type NewsPushProvider = typeof NEWS_PUSH_PROVIDERS[number];

function tokenHash(provider: NewsPushProvider, token: string) {
  return privacyHmacHash('news-push-token:' + provider + ':' + token);
}

type SavedSetting = { tokenHash: string | null };

function effectiveHash(provider: NewsPushProvider, saved?: SavedSetting | null) {
  if (saved) return saved.tokenHash;
  const configured = process.env['GUANYU_NEWS_PUSH_' + provider.toUpperCase() + '_TOKEN']?.trim();
  return configured && configured.length >= 32 ? tokenHash(provider, configured) : null;
}

export async function getNewsPushStates() {
  const rows = await prisma.newsPushProviderSetting.findMany({
    where: { provider: { in: [...NEWS_PUSH_PROVIDERS] } },
    select: { provider: true, tokenHash: true },
  });
  return NEWS_PUSH_PROVIDERS.map(provider => ({
    provider,
    enabled: Boolean(effectiveHash(provider, rows.find(row => row.provider === provider))),
  }));
}

export async function setNewsPushToken(provider: NewsPushProvider, token: string | null) {
  const hash = token === null ? null : tokenHash(provider, token);
  await prisma.newsPushProviderSetting.upsert({
    where: { provider },
    create: { provider, tokenHash: hash },
    update: { tokenHash: hash },
  });
  return { provider, enabled: hash !== null };
}

export async function authenticateNewsPush(provider: string, authorization: string | null): Promise<NewsPushProvider> {
  if (provider !== 'muse' && provider !== 'dot') throw new AccessError('来源未启用。', 404);
  const settings = await prisma.newsPushProviderSetting.findUnique({
    where: { provider }, select: { tokenHash: true },
  });
  const hash = effectiveHash(provider, settings);
  if (!hash) throw new AccessError('来源未启用。', 404);
  const bearer = authorization?.match(/^Bearer ([^\s]{1,512})$/i)?.[1];
  if (!bearer || !timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(tokenHash(provider, bearer), 'hex'))) {
    throw new AccessError('推送鉴权失败。', 401);
  }
  return provider;
}
