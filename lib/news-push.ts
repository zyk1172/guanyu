import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { prisma } from './prisma';
import { AccessError } from './access';
import { crawlUrl } from './article-crawl-policy';
import { publisherKey, storyUrl } from './home-news-core';
import { HOME_NEWS_RETENTION_MS, type HomeHeadline } from './home-news-types';
import type { RssSource } from './rss-service';
import type { Snapshot } from './home-news-service';

const providers = { muse: 'Muse', dot: 'Dot' } as const;
type Provider = keyof typeof providers;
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

function config(provider: Provider) {
  const prefix = 'GUANYU_NEWS_PUSH_' + provider.toUpperCase();
  const token = process.env[prefix + '_TOKEN']?.trim();
  const hosts = new Set((process.env[prefix + '_HOSTS'] || '').split(',').map(host => host.trim().toLowerCase()).filter(Boolean));
  return token && token.length >= 32 && hosts.size ? { token, hosts } : null;
}

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function isProvider(value: string): value is Provider {
  return Object.hasOwn(providers, value);
}

export function authenticateNewsPush(provider: string, authorization: string | null) {
  if (!isProvider(provider)) throw new AccessError('来源未启用。', 404);
  const settings = config(provider);
  if (!settings) throw new AccessError('来源未启用。', 404);
  const expected = Buffer.from('Bearer ' + settings.token);
  const supplied = Buffer.from(authorization || '');
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    throw new AccessError('推送鉴权失败。', 401);
  }
  return { provider, hosts: settings.hosts };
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

export async function storeNewsPush(provider: Provider, hosts: Set<string>, body: unknown) {
  const input = eventSchema.parse(body);
  const url = crawlUrl(input.url, hosts);
  const publishedAt = new Date(input.publishedAt);
  if (!url || publishedAt.getTime() > Date.now() + 300_000 || publishedAt.getTime() <= Date.now() - HOME_NEWS_RETENTION_MS) {
    throw new AccessError('原文链接或发布时间不符合来源设置。');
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
  const batches = await Promise.allSettled((Object.keys(providers) as Provider[]).map(async provider => {
    const settings = config(provider);
    if (!settings) return null;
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
      return crawlUrl(headline.url, settings.hosts) ? [{ ...row, headline }] : [];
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
