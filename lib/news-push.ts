import { createHash } from 'node:crypto';
import { z } from 'zod';
import { prisma } from './prisma';
import { AccessError } from './access';
import { getNewsPushStates, type NewsPushProvider } from './news-push-settings';
import { assertPublicOutboundUrl, UnsafeOutboundUrlError } from './safe-outbound';
import { publisherKey, storyUrl } from './home-news-core';
import { HOME_NEWS_RETENTION_MS, type HomeHeadline } from './home-news-types';
import type { RssSource } from './rss-service';
import type { Snapshot } from './home-news-service';

const providers = { muse: 'Muse', dot: 'Dot' } as const;
const languages = ['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'de-DE', 'it-IT'] as const;
const eventSchema = z.object({
  eventId: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(500),
  url: z.string().max(2048),
  publisher: z.string().trim().min(1).max(120),
  publishedAt: z.iso.datetime({ offset: true }),
  language: z.enum(languages),
  summary: z.string().trim().max(360).optional(),
}).strict();

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function newsLink(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}

export async function readPushBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new AccessError('缺少请求内容。');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 8192) {
      await reader.cancel();
      throw new AccessError('请求内容过大。', 413);
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new AccessError('请求格式不正确。');
  }
}

export async function storeNewsPush(provider: NewsPushProvider, body: unknown) {
  const input = eventSchema.parse(body);
  const url = newsLink(input.url);
  const publishedAt = new Date(input.publishedAt);
  if (!url || publishedAt.getTime() > Date.now() + 300_000 || publishedAt.getTime() <= Date.now() - HOME_NEWS_RETENTION_MS) {
    throw new AccessError('请提供公开 HTTPS 新闻链接和有效的近期发布时间。');
  }
  try {
    await assertPublicOutboundUrl(url.href, { requireHttps: true, timeoutMs: 2500 });
  } catch (error) {
    if (error instanceof UnsafeOutboundUrlError || /ENOTFOUND|EAI_NONAME/.test(String(error))) {
      throw new AccessError('原文链接必须指向可解析的公网地址。');
    }
    throw new AccessError('暂时无法校验原文地址，请稍后重试。', 503);
  }
  const sourceId = 'push-' + provider;
  const canonical = storyUrl(url.href);
  const cacheKey = 'news-push:' + provider + ':' + hash(input.eventId);
  const headline: HomeHeadline = {
    id: sourceId + ':' + canonical,
    title: input.title,
    sourceId,
    sourceName: providers[provider],
    publisher: publisherKey(url.href),
    publisherName: input.publisher,
    publishedAt: publishedAt.toISOString(),
    summary: input.summary,
    url: canonical,
    feedRank: 0,
  };
  const inserted = await prisma.newsSearchCache.createMany({
    data: {
      cacheKey, status: 'COMPLETED', leaseUntil: new Date(0),
      expiresAt: new Date(publishedAt.getTime() + HOME_NEWS_RETENTION_MS),
      resultJson: JSON.stringify({ language: input.language, headline }),
    },
    skipDuplicates: true,
  });
  return inserted.count > 0;
}

export async function loadPublicNewsPush(language: string) {
  const states = await getNewsPushStates().catch(() => {
    console.warn('[news-push] could not read provider settings');
    return [];
  });
  const batches = await Promise.allSettled(states.filter(state => state.enabled).map(async ({ provider }) => {
    const id = 'push-' + provider;
    const source: RssSource = {
      id, name: providers[provider], nameZh: providers[provider], region: 'push', country: '',
      feedUrl: '', websiteUrl: '', headlineOnly: true, rssAvailability: 'authorized_push', termsNote: '',
    };
    const rows = await prisma.newsSearchCache.findMany({
      where: {
        cacheKey: { startsWith: 'news-push:' + provider + ':' },
        expiresAt: { gt: new Date() },
        resultJson: { startsWith: JSON.stringify({ language }).slice(0, -1) + ',' },
      },
      orderBy: [{ expiresAt: 'desc' }, { cacheKey: 'asc' }], take: 80,
      select: { resultJson: true, cacheKey: true, createdAt: true },
    });
    const records = rows.flatMap(row => {
      if (!row.resultJson) return [];
      const { headline } = JSON.parse(row.resultJson) as { headline: HomeHeadline };
      return newsLink(headline.url) ? [{ ...row, headline }] : [];
    });
    return { source, records };
  }));
  const sources: RssSource[] = [];
  const headlines: HomeHeadline[] = [];
  const revisions: string[] = [];
  let latest = 0;
  for (const result of batches) {
    if (result.status === 'rejected') {
      console.warn('[news-push] could not read a configured provider');
      continue;
    }
    const batch = result.value;
    if (!batch?.records.length) continue;
    sources.push(batch.source);
    batch.records.forEach((row, feedRank) => {
      headlines.push({ ...row.headline, feedRank });
      revisions.push(row.cacheKey, row.createdAt.toISOString());
      latest = Math.max(latest, row.createdAt.getTime());
    });
  }
  return { sources, headlines, revision: revisions.length ? hash(revisions.join(':')).slice(0, 16) : undefined, latest };
}

export function mergePublicNewsPush(snapshot: Snapshot, pushed: Awaited<ReturnType<typeof loadPublicNewsPush>>): Snapshot {
  const seen = new Set(snapshot.headlines.map(item => storyUrl(item.url)));
  const headlines = pushed.headlines.filter(item => {
    const url = storyUrl(item.url);
    if (seen.has(url)) return false;
    seen.add(url);
    return true;
  });
  return { ...snapshot, headlines: [...snapshot.headlines, ...headlines] };
}
