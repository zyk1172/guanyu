import { browserFeedId, searchArchive } from '@/lib/home-news-history';
import { after, NextResponse } from 'next/server';
import { AccessError, reserveAccessAttempt } from '@/lib/access';
import { loadPublicNewsPush, mergePublicNewsPush } from '@/lib/news-push';
import {
  FeedRefreshingError,
  homeNewsCacheKey,
  homeNewsPayload,
  loadLocalHomeSnapshot,
  readHomeSnapshot,
  refreshHomeSnapshot,
  type Snapshot,
} from '@/lib/home-news-service';
import { HOME_NEWS_REFRESH_MS, type HomeNewsResponse } from '@/lib/home-news-types';
import { requireClientIp } from '@/lib/rate-limit';
import { sameOriginResponse } from '@/lib/request-security';
import { getRssContext, type RssSource } from '@/lib/rss-service';
import { normalizeReportLanguage } from '@/lib/types';

export const runtime = 'nodejs';
export const maxDuration = 30;

const privateHeaders = { 'Cache-Control': 'private, no-store' };

function requestLanguage(request: Request) {
  return normalizeReportLanguage(new URL(request.url).searchParams.get('locale'));
}

function newsResponse(
  request: Request,
  snapshot: Snapshot,
  sources: RssSource[],
  language: string,
  cacheKey: string,
  options: { sharedVersion: string | null; stale?: boolean; pushRevision?: string },
) {
  const headers = new Headers(privateHeaders);
  if (request.method === 'GET') {
    // Image tickets are renewed on the same hourly boundary as snapshot freshness.
    const hour = Math.floor(Date.now() / HOME_NEWS_REFRESH_MS);
    const etag = `"rss-v4-${cacheKey}-${language}-${options.sharedVersion}-${options.pushRevision || ''}-${hour}"`;
    headers.set('ETag', etag);
    if (!options.stale && request.headers.get('if-none-match') === etag) {
      return new Response(null, { status: 304, headers });
    }
  }
  const payload: HomeNewsResponse = {
    ...homeNewsPayload(snapshot, sources, language, options.stale),
    cacheKey,
    sharedVersion: options.sharedVersion,
    ...(options.pushRevision ? { pushRevision: options.pushRevision } : {}),
  };
  return NextResponse.json(payload, { headers });
}

function unavailable(status = 503) {
  return NextResponse.json({ error: '新闻暂时无法读取，请稍后刷新，或使用关键词搜索。' }, { status, headers: privateHeaders });
}

export async function GET(request: Request) {
  try {
    const language = requestLanguage(request);
    const { sources, configSource } = await getRssContext(request);
    const cacheKey = homeNewsCacheKey(sources, language);
    const [cached, pushed] = await Promise.all([
      readHomeSnapshot(cacheKey),
      configSource === 'admin' ? loadPublicNewsPush(language) : null,
    ]);
    const availableSources = [...sources, ...(pushed?.sources ?? [])];
    const pushSnapshot = pushed?.headlines.length ? {
      headlines: [], index: [], sourceErrors: [], indexAvailable: false, fetchedAt: new Date(pushed.latest).toISOString(),
    } satisfies Snapshot : undefined;
    const params = new URL(request.url).searchParams;
    if (params.has('keyword')) {
      const keyword = params.get('keyword')!.trim();
      const source = params.get('source') || 'all';
      const allowed = availableSources.filter(item => source === 'all' || browserFeedId(item) === source);
      if (!allowed.length || !keyword || keyword.length > 128) return unavailable(400);
      const snapshot = cached?.data ?? pushSnapshot;
      const headlines = await searchArchive(allowed, keyword, snapshot && pushed ? mergePublicNewsPush(snapshot, pushed) : snapshot);
      const { sourceHeadlines } = homeNewsPayload({
        headlines, fetchedAt: new Date().toISOString(), index: [], sourceErrors: [], indexAvailable: false,
      }, allowed, language);
      const decorated = new Map(Object.values(sourceHeadlines || {}).flat().map(item => [item.url, item]));
      return NextResponse.json({ headlines: headlines.map(item => decorated.get(item.url)).filter(Boolean) }, { headers: privateHeaders });
    }
    if (cached?.stale) {
      after(async () => {
        try {
          await refreshHomeSnapshot(cacheKey, sources, language);
        } catch {
          // The last successful snapshot remains readable while upstream is unavailable.
        }
      });
    }
    const snapshot = cached?.data ?? await refreshHomeSnapshot(cacheKey, sources, language).catch(error => {
      if (!pushSnapshot) throw error;
      return pushSnapshot;
    });
    return newsResponse(request, pushed ? mergePublicNewsPush(snapshot, pushed) : snapshot, availableSources, language, cacheKey, {
      sharedVersion: snapshot === pushSnapshot ? null : snapshot.fetchedAt,
      stale: cached?.stale,
      pushRevision: pushed?.revision,
    });
  } catch (error) {
    return unavailable(error instanceof FeedRefreshingError ? 409 : 503);
  }
}

export async function POST(request: Request) {
  const rejected = sameOriginResponse(request);
  if (rejected) return rejected;
  try {
    await reserveAccessAttempt('home-news-refresh', requireClientIp(request), 3, 5 * 60_000);
    const language = requestLanguage(request);
    const { sources, configSource } = await getRssContext(request);
    const cacheKey = homeNewsCacheKey(sources, language);
    const cached = await readHomeSnapshot(cacheKey);
    const [snapshot, pushed] = await Promise.all([
      loadLocalHomeSnapshot(sources, language, cached?.data),
      configSource === 'admin' ? loadPublicNewsPush(language) : null,
    ]);
    return newsResponse(request, pushed ? mergePublicNewsPush(snapshot, pushed) : snapshot,
      [...sources, ...(pushed?.sources ?? [])], language, cacheKey, {
        sharedVersion: cached?.data.fetchedAt ?? null,
        pushRevision: pushed?.revision,
      });
  } catch (error) {
    return unavailable(error instanceof AccessError ? error.status : 503);
  }
}
