import { getCurrentUser } from '@/lib/auth';
import { getSuperAdminStatus } from '@/lib/admin';
import { getOrCreateAppSetting, hasActivePro } from '@/lib/billing';
import { ensureRuntimeSchema } from '@/lib/db-bootstrap';
import { prisma } from '@/lib/prisma';
import {
  RSS_SOURCE_CATALOG,
  getEffectiveRssSourceConfig,
  getRssSourceCatalog,
  parseRssXml,
  parseRssSourceConfig,
  resolveRssSources,
  validateCustomRssUrl,
} from '@/lib/rss-core.mjs';
import { assertPublicOutboundUrl, safeOutboundRequest } from '@/lib/safe-outbound';
import { privacyHmacHash } from '@/lib/privacy-hash';
import { decodePublisherText } from '@/lib/publisher-text';
import { XMLValidator } from 'fast-xml-parser';

type RssHeadline = {
  id: string;
  sourceId: string;
  sourceName: string;
  title: string;
  url: string;
  publishedAt: string;
  summary?: string;
  imageUrl?: string;
  originalPublisherUrl?: string;
};

export type RssSource = {
  id: string;
  name: string;
  nameZh: string;
  region: string;
  country: string;
  feedUrl: string;
  feedUrlZh?: string;
  headlineOnly?: boolean;
  websiteUrl: string;
  feedFormat?: 'rss' | 'html';
  rssAvailability: string;
  termsNote: string;
  termsNoteZh?: string;
};


const FETCH_TIMEOUT_MS = 12_000;
const MAX_RESPONSE_BYTES = 512 * 1024;
// These official XML feeds include article bodies even though we only consume metadata.
const EXTENDED_FEED_URLS = new Set(RSS_SOURCE_CATALOG
  .filter(source => source.headlineOnly)
  .flatMap(source => source.feedUrlZh ? [source.feedUrl, source.feedUrlZh] : [source.feedUrl]));
const MAX_OFFICIAL_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const CACHE_TTL_MS = 2 * 60 * 1000;

type CachedFeed = {
  expiresAt: number;
  xml: string;
};

const feedCache = new Map<string, CachedFeed>();
const feedPending = new Map<string, Promise<string>>();
let activeFetches = 0;

function displaySource(source: RssSource) {
  return {
    id: source.id,
    name: source.name,
    nameZh: source.nameZh,
    region: source.region,
    country: source.country,
    websiteUrl: source.websiteUrl,
    rssAvailability: source.rssAvailability,
    termsNote: source.termsNote,
    termsNoteZh: source.termsNoteZh || (source.rssAvailability === 'official_public'
      ? '官方公开 RSS；展示与使用仍须遵守发布者条款。'
      : source.rssAvailability === 'official_headline_fallback'
        ? '官方首页标题源；官方旧 RSS 条目更新滞后，因此不作为默认内容源。'
        : '官方 RSS；商业展示或再利用须另行确认发布者授权。'),
  };
}

async function assertPublicRssUrl(value: string) {
  const normalized = validateCustomRssUrl(value);
  if (!normalized) throw new Error('RSS 地址不符合安全要求。');
  const { target } = await assertPublicOutboundUrl(normalized);
  return target;
}

type FeedValidators = { url: string; etag?: string; modified?: string };

class FeedFailure extends Error {
  constructor(message: string, readonly code: string, readonly retryAt?: number) {
    super(message);
  }
}

function retryAfter(value: string | null, now = Date.now()) {
  if (!value) return now + 60 * 60_000;
  const time = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value);
  return Number.isFinite(time) ? Math.max(now + 60_000, time) : now + 60 * 60_000;
}

async function requestFeedXml(feedUrl: string, validators?: FeedValidators) {
  const deadline=Date.now()+FETCH_TIMEOUT_MS;
  let target = await assertPublicRssUrl(feedUrl);
  for (let attempt = 0; attempt <= MAX_REDIRECTS; attempt += 1) {
    const remaining=deadline-Date.now();if(remaining<=0)throw new Error('RSS 源响应超时。');
    const response = await safeOutboundRequest(target, {
      timeoutMs: remaining,
      maxBytes: EXTENDED_FEED_URLS.has(feedUrl) ? MAX_OFFICIAL_RESPONSE_BYTES : MAX_RESPONSE_BYTES,
      headers: {
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, text/html;q=0.8, */*;q=0.1',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'User-Agent': 'GuanyuRSS/1.0 (+https://guanyu-seven.vercel.app)',
        ...(validators?.url === target.href && validators.etag ? { 'If-None-Match': validators.etag } : {}),
        ...(validators?.url === target.href && validators.modified ? { 'If-Modified-Since': validators.modified } : {}),
      },
    });

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location || attempt === MAX_REDIRECTS) throw new Error('RSS 重定向次数过多。');
      target = await assertPublicRssUrl(new URL(location, target).toString());
      continue;
    }
    if (response.status === 304 && validators?.url === target.href) return { xml: null, validators };
    if (response.status < 200 || response.status >= 300) {
      const restricted = response.status === 401 || response.status === 403;
      const throttled = response.status === 429;
      throw new FeedFailure('RSS HTTP ' + response.status, throttled ? 'rate-limited' : restricted ? 'restricted' : 'http-error',
        throttled || restricted ? retryAfter(response.headers.get('retry-after')) : undefined);
    }
    return {
      xml: decodePublisherText(response.body, response.headers.get('content-type') || ''),
      validators: {
        url: target.href,
        etag: response.headers.get('etag')?.slice(0, 512),
        modified: response.headers.get('last-modified')?.slice(0, 128),
      },
    };
  }
  throw new Error('RSS 获取失败。');
}

export async function fetchFeedXml(feedUrl: string) {
  if (activeFetches >= 48) throw new Error('新闻源同步繁忙，请稍候。');
  activeFetches += 1;
  try {
    const response = await requestFeedXml(feedUrl);
    return response.xml ?? '';
  } finally {
    activeFetches -= 1;
  }
}

export async function getCachedFeedXml(feedUrl: string) {
  const cached = feedCache.get(feedUrl);
  if (cached && cached.expiresAt > Date.now()) return cached.xml;
  let pending = feedPending.get(feedUrl);
  if (!pending) {
    if(feedPending.size>=40)throw new Error('新闻源同步繁忙，请稍候。');
    pending = fetchFeedXml(feedUrl).then(xml => {
      if (feedCache.size >= 64) feedCache.delete(feedCache.keys().next().value!);
      feedCache.set(feedUrl, { xml, expiresAt: Date.now() + CACHE_TTL_MS });
      return xml;
    }).finally(() => feedPending.delete(feedUrl));
    feedPending.set(feedUrl, pending);
  }
  return pending;
}
function clientError(error: unknown) {
  if (error instanceof FeedFailure) return 'RSS 源暂时无法读取。';
  const message = error instanceof Error ? error.message : '';
  if (/超时|Timeout|Abort/i.test(message)) return 'RSS 源响应超时。';
  if (/状态/.test(message)) return 'RSS 源暂时不可用。';
  return 'RSS 源暂时无法读取。';
}

function localizedSources(config: ReturnType<typeof parseRssSourceConfig>, locale: string): RssSource[] {
  return resolveRssSources(config).map(source => ({
    ...source,
    feedUrl: locale.startsWith('zh') ? source.feedUrlZh || source.feedUrl : source.feedUrl,
  }));
}

export async function getAdminRssSources(locale: string) {
  await ensureRuntimeSchema();
  const setting = await getOrCreateAppSetting();
  return localizedSources(parseRssSourceConfig(setting.adminRssFeedIdsJson), locale);
}

export async function getRssContext(request: Request) {
    await ensureRuntimeSchema();
    const currentUser = await getCurrentUser(request);
    const appSetting = await getOrCreateAppSetting();
    let canUseOwnApi = false;
    let personalConfig: unknown = undefined;

    if (currentUser) {
      const [account, settings, isSuperAdmin] = await Promise.all([
        prisma.user.findUnique({ where: { id: currentUser.id }, select: { planType: true, proAccessExpiresAt: true } }),
        prisma.userSettings.findUnique({ where: { userId: currentUser.id }, select: { rssFeedUrlsJson: true } }),
        getSuperAdminStatus(currentUser.id),
      ]);
      canUseOwnApi = isSuperAdmin || hasActivePro(account || {});
      personalConfig = settings?.rssFeedUrlsJson;
    }

    const personal = canUseOwnApi ? parseRssSourceConfig(personalConfig, []) : null;
    const config = getEffectiveRssSourceConfig({
      canUseOwnApi,
      adminConfig: appSetting.adminRssFeedIdsJson,
      personalConfig,
    });
    const locale = new URL(request.url).searchParams.get('locale') || 'zh-CN';
    const sources = localizedSources(config, locale);
    return { sources, catalog: (getRssSourceCatalog() as RssSource[]).map(displaySource), config, configSource: personal && (personal.catalogIds.length || personal.customFeeds.length) ? 'personal' : 'admin' };
}

type FeedState = {
  validators?: FeedValidators;
  headlines?: RssHeadline[];
  checkedAt?: string;
  lastSuccess?: string;
  failure?: string;
  retryAt?: number;
};

const sourceHealthKey = (source: RssSource) => 'rss-health:' + privacyHmacHash(
  JSON.stringify([source.id, source.feedUrl, source.feedFormat, source.name, source.headlineOnly]),
);
const sourceSync = new Map<string, Promise<RssHeadline[]>>();
const FEED_HEALTH_TTL = 7 * 24 * 60 * 60_000;

function decodeFeedState(value: string | null | undefined): FeedState {
  try {
    return value ? JSON.parse(value) as FeedState : {};
  } catch {
    return {};
  }
}

function failureCode(error: unknown) {
  if (error instanceof FeedFailure) return error.code;
  return /timeout|timed out|超时|abort/i.test(String(error)) ? 'timeout' : 'network-error';
}

async function syncFeed(source: RssSource, key: string, force: boolean) {
  const cached = await prisma.newsSearchCache.findUnique({ where: { cacheKey: key } });
  const previous = cached && cached.expiresAt.getTime() > Date.now() ? decodeFeedState(cached.resultJson) : {};
  const now = Date.now();
  if (previous.retryAt && previous.retryAt > now) {
    throw new FeedFailure('新闻源处于暂停期。', previous.failure || 'rate-limited', previous.retryAt);
  }
  if (!force && previous.checkedAt && now - Date.parse(previous.checkedAt) < CACHE_TTL_MS) {
    if (previous.failure) throw new FeedFailure('新闻源暂时无法读取。', previous.failure);
    if (previous.headlines?.length) return previous.headlines;
  }
  const save = async (state: FeedState) => {
    const data = {
      status: 'COMPLETED', leaseUntil: new Date(0),
      expiresAt: new Date(Math.max(Date.now() + FEED_HEALTH_TTL, state.retryAt ?? 0)),
      resultJson: JSON.stringify({ ...state, checkedAt: new Date().toISOString() }),
    };
    if (cached) {
      await prisma.newsSearchCache.updateMany({ where: { id: cached.id, updatedAt: cached.updatedAt }, data });
    } else {
      await prisma.newsSearchCache.createMany({ data: { cacheKey: key, ...data }, skipDuplicates: true });
    }
  };

  try {
    if (activeFetches >= 48) throw new FeedFailure('新闻源同步繁忙。', 'busy');
    activeFetches += 1;
    const response = await requestFeedXml(source.feedUrl, previous.validators).finally(() => { activeFetches -= 1; });
    const headlines = response.xml === null ? previous.headlines ?? [] : parseRssXml(response.xml, source) as RssHeadline[];
    if (!headlines.length) {
      const xml = response.xml ?? '';
      const validFeed = source.feedFormat === 'html' || (/<(?:rss|feed|(?:\w+:)?rdf)(?:\s|>)/i.test(xml) && XMLValidator.validate(xml) === true);
      throw new FeedFailure('新闻源没有可读取的标题。', validFeed ? 'empty' : 'format-error');
    }
    await save({ headlines, validators: response.validators, lastSuccess: new Date().toISOString() });
    return headlines;
  } catch (error) {
    await save({ ...previous, failure: failureCode(error), retryAt: error instanceof FeedFailure ? error.retryAt : undefined });
    throw error;
  }
}

function syncConfiguredFeed(source: RssSource, force: boolean) {
  const key = sourceHealthKey(source);
  const pending = sourceSync.get(key);
  if (pending) return pending;
  const sync = syncFeed(source, key, force).finally(() => sourceSync.delete(key));
  sourceSync.set(key, sync);
  return sync;
}

export async function getRssHealth(sources: RssSource[]) {
  const rows = await prisma.newsSearchCache.findMany({
    where: { cacheKey: { in: sources.map(sourceHealthKey) }, expiresAt: { gt: new Date() } },
    select: { cacheKey: true, resultJson: true },
  });
  const states = new Map(rows.map(row => [row.cacheKey, decodeFeedState(row.resultJson)]));
  return sources.map(source => {
    const state = states.get(sourceHealthKey(source));
    const latest = Math.max(0, ...(state?.headlines ?? []).map(item => Date.parse(item.publishedAt) || 0));
    return {
      id: source.id, name: source.nameZh || source.name,
      checkedAt: state?.checkedAt, lastSuccess: state?.lastSuccess,
      latestArticle: latest ? new Date(latest).toISOString() : undefined,
      failure: state?.failure, retryAt: state?.retryAt,
    };
  });
}

export async function loadRssSources(sources: RssSource[], readFeed?: typeof getCachedFeedXml, force = false) {
    const settled = await Promise.allSettled(sources.map(async source => readFeed
      ? parseRssXml(await readFeed(source.feedUrl), source) as RssHeadline[]
      : syncConfiguredFeed(source, force),
    ));
    const sourceErrors: Array<{ sourceId: string; message: string }> = [];
    const headlines = settled.flatMap((result, index) => {
      if (result.status === 'fulfilled') return result.value.slice(0, 30);
      const source = sources[index];
      const message = clientError(result.reason);
      console.info('[rss-source-fetch]', source.region === 'custom' ? 'custom' : source.id, message);
      sourceErrors.push({ sourceId: source.id, message });
      return [];
    });

    headlines.sort((a, b) => {
      const bTime = b.publishedAt ? Date.parse(b.publishedAt) : 0;
      const aTime = a.publishedAt ? Date.parse(a.publishedAt) : 0;
      return bTime - aTime;
    });

    return { headlines, sourceErrors, fetchedAt: new Date().toISOString() };
}

export async function getRssPayload(request: Request) {
  const context = await getRssContext(request);
  const data = await loadRssSources(context.sources);
  return { ...context, sources: context.sources.map(displaySource), ...data };
}
