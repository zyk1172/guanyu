import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { ArticleHttpError, readNewsArticle, type ParseResult } from './article-extraction';
import { ArticleInputError } from './article-input';
import { ARTICLE_CRAWLER_AGENT, crawlUrl, robotsAllows } from './article-crawl-policy';
import { prisma } from './prisma';
import { privacyHmacHash } from './privacy-hash';
import { safeOutboundRequest } from './safe-outbound';
import type { HomeHeadline } from './home-news-types';

const HOUR = 60 * 60_000;
const CRAWLER_USER_AGENT = ARTICLE_CRAWLER_AGENT + '/1.0 (+https://guanyu-seven.vercel.app)';
const hosts = () => new Set((process.env.GUANYU_ARTICLE_CRAWL_HOSTS || '').split(',').map(host => host.trim().toLowerCase()).filter(Boolean));
export const articleCrawlAllowsHost = (host: string) => hosts().has(host);
const cacheKey = (url: URL) => 'article-crawl:' + privacyHmacHash(url.href);
const hostKey = (host: string) => 'article-crawl:host:' + privacyHmacHash(host);

const limitsSchema = z.object({
  maxArticlesPerHour: z.number().int().min(1).max(3).default(2),
  delayMs: z.number().int().min(1000).max(5000).default(1500),
  pathPrefixes: z.array(z.string().startsWith('/')).max(20).default(['/']),
}).strict();

function hostLimits(host: string) {
  if (!process.env.GUANYU_ARTICLE_CRAWL_LIMITS_JSON) return limitsSchema.parse({});
  try {
    const settings = JSON.parse(process.env.GUANYU_ARTICLE_CRAWL_LIMITS_JSON) as Record<string, unknown>;
    const result = limitsSchema.safeParse(Object.hasOwn(settings, host) ? settings[host] : {});
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

function matchesPrefix(path: string, prefix: string) {
  try {
    const decoded = decodeURIComponent(path);
    if (decoded.includes('\\') || decoded.split('/').some(segment => segment === '..' || segment === '.')) return false;
    return prefix.endsWith('/') ? decoded.startsWith(prefix) : decoded === prefix || decoded.startsWith(prefix + '/');
  } catch {
    return false;
  }
}

export function articleCrawlerEnabled() {
  return hosts().size > 0;
}

export async function readCrawledArticle(input: string): Promise<ParseResult | null> {
  const approved = hosts();
  const url = crawlUrl(input, approved);
  if (!url || !hostLimits(url.hostname)?.pathPrefixes.some(prefix => matchesPrefix(url.pathname, prefix))) return null;
  const entry = await prisma.newsSearchCache.findUnique({ where: { cacheKey: cacheKey(url) } });
  if (!entry?.resultJson || entry.status !== 'COMPLETED' || entry.expiresAt <= new Date()) return null;
  try {
    const article = JSON.parse(entry.resultJson) as ParseResult;
    const target = crawlUrl(article.url, approved);
    return target?.origin === url.origin && hostLimits(target.hostname)?.pathPrefixes.some(prefix => matchesPrefix(target.pathname, prefix))
      ? article : null;
  } catch {
    return null;
  }
}

export async function readCrawledArticleForAnalysis(input: string) {
  const modelHosts = new Set((process.env.GUANYU_ARTICLE_MODEL_HOSTS || '').split(',').map(host => host.trim().toLowerCase()).filter(Boolean));
  return crawlUrl(input, modelHosts) ? readCrawledArticle(input) : null;
}

function httpPause(error: ArticleHttpError) {
  const now = Date.now();
  if (error.status === 429) {
    const value = error.retryAfter;
    const target = value && /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value || '');
    return { code: 'rate-limited', until: Number.isFinite(target) ? Math.max(now + 60_000, target) : now + HOUR };
  }
  return { code: 'restricted', until: now + 24 * HOUR };
}

async function recordCrawlState(key: string, code: string, until: number) {
  const data = {
    status: 'FAILED', leaseUntil: new Date(until), expiresAt: new Date(Math.max(until, Date.now() + 7 * 24 * HOUR)),
    resultJson: JSON.stringify({ code, checkedAt: new Date().toISOString() }),
  };
  await prisma.newsSearchCache.upsert({ where: { cacheKey: key }, create: { cacheKey: key, ...data }, update: data });
}

export async function getArticleCrawlHealth() {
  const approved = [...hosts()];
  const rows = await prisma.newsSearchCache.findMany({
    where: { cacheKey: { in: approved.map(hostKey) }, expiresAt: { gt: new Date() } },
    select: { cacheKey: true, resultJson: true, leaseUntil: true },
  });
  const byKey = new Map(rows.map(row => [row.cacheKey, row]));
  return approved.map(host => {
    const row = byKey.get(hostKey(host));
    const result = row?.resultJson ? JSON.parse(row.resultJson) as { code: string; checkedAt: string } : null;
    return { host, result, pausedUntil: row && row.leaseUntil.getTime() > Date.now() ? row.leaseUntil.toISOString() : null };
  });
}

export async function crawlRecentArticles(
  headlines: HomeHeadline[],
  transport = { request: safeOutboundRequest, read: readNewsArticle },
  priorities = new Set<string>(),
) {
  const approved = hosts();
  if (!approved.size) return { status: 'disabled' as const, hosts: 0, attempted: 0, saved: 0 };
  const clock = Date.now();
  const slot = Math.floor(clock / HOUR);
  const sorted = [...headlines].sort((a, b) => Number(priorities.has(b.url)) - Number(priorities.has(a.url))
    || (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0));
  const candidatesByHost = new Map<string, URL[]>();
  for (const headline of sorted) {
    const age = clock - Date.parse(headline.publishedAt);
    if (!Number.isFinite(age) || age < -5 * 60_000 || age > 2 * 24 * HOUR) continue;
    const url = crawlUrl(headline.url, approved);
    if (!url) continue;
    const candidates = candidatesByHost.get(url.hostname) ?? [];
    if (candidates.length < 12 && !candidates.some(candidate => candidate.href === url.href)) {
      candidates.push(url);
      candidatesByHost.set(url.hostname, candidates);
    }
  }
  if (!candidatesByHost.size) return { status: 'no-candidates' as const, hosts: 0, attempted: 0, saved: 0 };

  const lease = await prisma.newsSearchCache.createMany({
    data: [{ cacheKey: 'article-crawl:slot:' + slot, status: 'COMPLETED', leaseUntil: new Date(0), expiresAt: new Date(clock + 2 * HOUR) }],
    skipDuplicates: true,
  });
  if (!lease.count) return { status: 'already-run' as const, hosts: 0, attempted: 0, saved: 0 };
  await prisma.newsSearchCache.deleteMany({ where: { cacheKey: { startsWith: 'article-crawl:' }, expiresAt: { lt: new Date(clock) } } });

  const groups = [...candidatesByHost.entries()].sort(([a], [b]) => a.localeCompare(b));
  const offset = (slot * 6) % groups.length;
  const batch = [...groups.slice(offset), ...groups.slice(0, offset)].slice(0, 6);
  let attempted = 0;
  let saved = 0;
  await Promise.all(batch.map(async ([host, candidates]) => {
    const key = hostKey(host);
    try {
      const limits = hostLimits(host);
      if (!limits) {
        await recordCrawlState(key, 'invalid-policy', 0);
        return;
      }
      const existing = await prisma.newsSearchCache.findUnique({ where: { cacheKey: key }, select: { leaseUntil: true } });
      if (existing && existing.leaseUntil.getTime() > Date.now()) return;
      const robots = await transport.request(new URL('/robots.txt', candidates[0]), {
        headers: { 'User-Agent': CRAWLER_USER_AGENT }, requireHttps: true,
        maxBytes: 64 * 1024, timeoutMs: 2_000,
      });
      if (robots.status !== 200 && robots.status !== 404) {
        if (robots.status === 401 || robots.status === 403 || robots.status === 429) {
          const pause = httpPause(new ArticleHttpError(robots.status, robots.headers.get('retry-after')));
          await recordCrawlState(key, pause.code, pause.until);
        } else {
          await recordCrawlState(key, 'robots-unavailable', 0);
        }
        return;
      }

      const rules = robots.status === 200 ? robots.body.toString('utf8') : '';
      if (/^\s*<(?:!doctype|html|head|body)\b/i.test(rules)) {
        await recordCrawlState(key, 'robots-unavailable', 0);
        return;
      }
      const permits = (target: URL) => target.origin === candidates[0].origin
        && limits.pathPrefixes.some(prefix => matchesPrefix(target.pathname, prefix))
        && robotsAllows(rules, target);
      const eligible = candidates.filter(permits);
      let attempts = 0;
      let lastResult = eligible.length ? 'up-to-date' : 'robots-or-policy-denied';
      for (const url of eligible) {
        const articleKey = cacheKey(url);
        const cached = await prisma.newsSearchCache.findUnique({ where: { cacheKey: articleKey }, select: { status: true, expiresAt: true, leaseUntil: true } });
        if (cached && ((cached.status === 'COMPLETED' && cached.expiresAt.getTime() > Date.now()) || cached.leaseUntil.getTime() > Date.now())) continue;
        if (attempts > 0) await delay(limits.delayMs);
        attempts += 1;
        attempted += 1;
        try {
          const article = await transport.read(url.href, { userAgent: CRAWLER_USER_AGENT, timeoutMs: 6_000, permits });
          const data = {
            status: 'COMPLETED', resultJson: JSON.stringify(article),
            leaseUntil: new Date(0), expiresAt: new Date(Date.now() + 24 * HOUR),
          };
          await prisma.newsSearchCache.upsert({ where: { cacheKey: articleKey }, create: { cacheKey: articleKey, ...data }, update: data });
          saved += 1;
          lastResult = 'success';
        } catch (error) {
          if (error instanceof ArticleHttpError && [401, 403, 429].includes(error.status)) {
            const pause = httpPause(error);
            await recordCrawlState(key, pause.code, pause.until);
            return;
          }
          lastResult = error instanceof ArticleInputError ? error.code
            : /timeout|超时|abort/i.test(String(error)) ? 'timeout' : 'network-or-http-error';
          await recordCrawlState(articleKey, lastResult, Date.now() + 3 * HOUR);
        }
        if (attempts >= limits.maxArticlesPerHour) break;
      }
      await recordCrawlState(key, lastResult, 0);
    } catch {
      console.warn('[article-crawl] publisher sync failed');
    }
  }));
  return { status: 'completed' as const, hosts: batch.length, attempted, saved };
}
