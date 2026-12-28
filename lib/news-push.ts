import { createHash } from 'node:crypto';
import { z } from 'zod';
import { prisma } from './prisma';
import { AccessError } from './access';
import { ArticleInputError, assertArticleText } from './article-input';
import { fetchNewsThumbnail, renderNewsImage } from './news-media';
import { getNewsPushStates, type NewsPushProvider } from './news-push-settings';
import { assertPublicOutboundUrl, UnsafeOutboundUrlError } from './safe-outbound';
import { publisherKey, storyUrl } from './home-news-core';
import { AGENT_PUSH_SOURCE_ID, HOME_NEWS_RETENTION_MS, isNewsPushRef, type HomeHeadline } from './home-news-types';
import type { RssSource } from './rss-service';
import type { Snapshot } from './home-news-service';

export const AGENT_PUSH_SOURCE: RssSource = {
  id: AGENT_PUSH_SOURCE_ID,
  name: 'Agent push',
  nameZh: '智能体推送',
  region: 'push',
  country: '',
  feedUrl: '',
  websiteUrl: '',
  headlineOnly: true,
  rssAvailability: 'authorized_push',
  termsNote: '',
};
const languages = ['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'de-DE', 'it-IT'] as const;
const MAX_IMAGE_BYTES = 1024 * 1024;
const eventSchema = z.object({
  eventId: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(500),
  url: z.string().max(2048),
  publisher: z.string().trim().min(1).max(120),
  publishedAt: z.iso.datetime({ offset: true }),
  language: z.enum(languages),
  summary: z.string().trim().max(360).optional(),
  content: z.string().trim().min(50).max(30_000).optional(),
  imageBase64: z.string().min(1).max(4 * Math.ceil(MAX_IMAGE_BYTES / 3)).optional(),
  imageUrl: z.string().max(2048).optional(),
}).strict().refine(input => !input.imageUrl || !input.imageBase64, '请仅提供一种图片格式。');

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
    if (size > 1_750_000) {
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
  const canonical = storyUrl(url.href);
  const pushRef = provider + ':' + hash(input.eventId);
  const cacheKey = 'news-push:' + pushRef;
  const content = input.content;
  if (content) {
    try {
      assertArticleText(content, input.title);
    } catch (error) {
      if (error instanceof ArticleInputError) throw new AccessError(error.message, error.status);
      throw error;
    }
  }

  let jpeg: Uint8Array<ArrayBuffer> | undefined;
  if (input.imageBase64) {
    try {
      const bytes = Buffer.from(input.imageBase64, 'base64');
      if (bytes.length > MAX_IMAGE_BYTES || bytes.toString('base64') !== input.imageBase64) throw new Error('invalid_base64');
      jpeg = new Uint8Array(await renderNewsImage(bytes, true));
    } catch {
      throw new AccessError('请提供有效的 JPEG、PNG、WebP、AVIF 或 GIF 图片，原始文件不得超过 1 MiB。');
    }
  } else if (input.imageUrl !== undefined) {
    const image = newsLink(input.imageUrl);
    if (!image) throw new AccessError('图片链接必须是公开 HTTPS 地址。');
    try {
      jpeg = new Uint8Array(await fetchNewsThumbnail({ article: '', image: image.href, expires: 0 }, { original: true, allowArticleFallback: false }));
    } catch {
      // Keep the news available if its optional image is temporarily unavailable.
    }
  }

  const headline: HomeHeadline = {
    id: 'push-' + provider + ':' + canonical,
    title: input.title,
    sourceId: AGENT_PUSH_SOURCE.id,
    sourceName: AGENT_PUSH_SOURCE.name,
    publisher: publisherKey(url.href),
    publisherName: input.publisher,
    publishedAt: publishedAt.toISOString(),
    summary: input.summary,
    url: canonical,
    feedRank: 0,
  };
  const imageHref = '/api/news/push-image/' + encodeURIComponent(pushRef);

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${cacheKey}))`;
    const existing = await tx.newsSearchCache.findUnique({
      where: { cacheKey },
      select: { id: true, resultJson: true, newsPushMaterial: { select: { content: true } } },
    });
    if (!existing) {
      if (content || jpeg) headline.pushRef = pushRef;
      if (jpeg) headline.imageHref = imageHref;
      await tx.newsSearchCache.create({
        data: {
          cacheKey, status: 'COMPLETED', leaseUntil: new Date(0),
          expiresAt: new Date(publishedAt.getTime() + HOME_NEWS_RETENTION_MS),
          resultJson: JSON.stringify({ language: input.language, headline }),
          ...(content || jpeg ? { newsPushMaterial: { create: { content, jpeg } } } : {}),
        },
      });
      return { accepted: true, duplicate: false, contentAccepted: Boolean(content), imageAccepted: Boolean(jpeg) };
    }

    const saved = JSON.parse(existing.resultJson || '{}') as { language: string; headline?: HomeHeadline };
    if (saved.headline?.url !== canonical) throw new AccessError('该 eventId 已用于另一篇新闻。', 409);
    const newContent = existing.newsPushMaterial?.content ? undefined : content;
    const newJpeg = saved.headline.imageHref ? undefined : jpeg;
    if (newContent || newJpeg) {
      saved.headline.pushRef = pushRef;
      if (newJpeg) saved.headline.imageHref = imageHref;
      await tx.newsSearchCache.update({
        where: { id: existing.id },
        data: {
          resultJson: JSON.stringify(saved),
          newsPushMaterial: { upsert: { create: { content: newContent, jpeg: newJpeg }, update: { content: newContent, jpeg: newJpeg } } },
        },
      });
    }
    return {
      accepted: false,
      duplicate: !newContent && !newJpeg,
      ...(newContent || newJpeg ? { updated: true } : {}),
      contentAccepted: Boolean(newContent || existing.newsPushMaterial?.content),
      imageAccepted: Boolean(saved.headline.imageHref),
    };
  });
}

async function readPushMaterial(ref: unknown, fields: { content: boolean; jpeg: boolean }) {
  if (!isNewsPushRef(ref)) return null;
  const provider = ref.split(':', 1)[0];
  if (!(await getNewsPushStates()).some(state => state.provider === provider && state.enabled)) return null;
  const entry = await prisma.newsSearchCache.findUnique({
    where: { cacheKey: 'news-push:' + ref, status: 'COMPLETED', expiresAt: { gt: new Date() } },
    select: { resultJson: true, newsPushMaterial: { select: fields } },
  });
  if (!entry?.resultJson || !entry.newsPushMaterial) return null;
  const { headline } = JSON.parse(entry.resultJson) as { headline: HomeHeadline };
  return { headline, material: entry.newsPushMaterial };
}

export async function readNewsPushForAnalysis(ref: string, url: string) {
  const article = await readPushMaterial(ref, { content: true, jpeg: false });
  if (!article || article.headline.url !== storyUrl(url)) return null;
  const { headline, material } = article;
  return {
    title: headline.title, source: headline.publisherName || headline.publisher,
    content: material.content, publishedAt: headline.publishedAt, url: headline.url, pushRef: ref,
  };
}

export async function readNewsPushImage(ref: unknown) {
  return (await readPushMaterial(ref, { content: false, jpeg: true }))?.material.jpeg ?? null;
}

export async function readNewsPushForAudit(ref: string, url: string, content: string) {
  const push = await readPushMaterial(ref, { content: true, jpeg: true });
  return push?.headline.url === storyUrl(url)
    ? { suppliedContent: push.material.content === content, jpeg: push.material.jpeg }
    : null;
}

export async function loadPublicNewsPush(language?: string) {
  const states = await getNewsPushStates();
  const batches = await Promise.all(states.filter(state => state.enabled).map(async ({ provider }) => {
    const rows = await prisma.newsSearchCache.findMany({
      where: {
        cacheKey: { startsWith: 'news-push:' + provider + ':' },
        status: 'COMPLETED',
        expiresAt: { gt: new Date() },
        ...(language ? { resultJson: { startsWith: JSON.stringify({ language }).slice(0, -1) + ',' } } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { cacheKey: 'asc' }], take: 80,
      select: { resultJson: true, cacheKey: true, createdAt: true, updatedAt: true },
    });
    return rows.flatMap(row => {
      if (!row.resultJson) return [];
      try {
        const { headline } = JSON.parse(row.resultJson) as { headline: HomeHeadline };
        return newsLink(headline.url) ? [{ cacheKey: row.cacheKey, createdAt: row.createdAt, updatedAt: row.updatedAt, headline }] : [];
      } catch {
        return [];
      }
    });
  }));
  const records = batches.flat().sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.cacheKey.localeCompare(b.cacheKey));
  const seen = new Set<string>();
  const unique = records.filter(row => {
    const key = storyUrl(row.headline.url);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 80);
  const headlines = unique.map((row, feedRank) => ({
    ...row.headline,
    sourceId: AGENT_PUSH_SOURCE.id,
    sourceName: AGENT_PUSH_SOURCE.name,
    receivedAt: row.createdAt.toISOString(),
    feedRank,
  }));
  const revision = unique.length ? hash(JSON.stringify(unique.map(row => [row.cacheKey, row.updatedAt]))).slice(0, 16) : undefined;
  return { headlines, revision, latest: unique[0]?.createdAt.getTime() ?? 0 };
}

export function mergePublicNewsPush(snapshot: Snapshot, pushed: Awaited<ReturnType<typeof loadPublicNewsPush>>): Snapshot {
  const seen = new Set(snapshot.headlines.filter(item => item.sourceId === AGENT_PUSH_SOURCE_ID).map(item => storyUrl(item.url)));
  const headlines = pushed.headlines.filter(item => {
    const url = storyUrl(item.url);
    if (seen.has(url)) return false;
    seen.add(url);
    return true;
  });
  return { ...snapshot, headlines: [...snapshot.headlines, ...headlines] };
}
