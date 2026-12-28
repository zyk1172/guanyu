import { articleCrawlAllowsHost, articleCrawlerEnabled, crawlRecentArticles } from './article-crawl';
import { publisherKey, rankHomeNews } from './home-news-core';
import { homeNewsCacheKey, readHomeSnapshot, refreshHomeSnapshot } from './home-news-service';
import { getAdminRssSources, loadRssSources } from './rss-service';
import { RSS_SOURCE_CATALOG } from './rss-core.mjs';
import { loadPublicNewsPush, mergePublicNewsPush } from './news-push';

async function loadCrawlFeedHeadlines() {
  const feedIds = new Set((process.env.GUANYU_ARTICLE_CRAWL_FEED_IDS || '').split(',').map(value => value.trim()));
  const sources = RSS_SOURCE_CATALOG.filter(source =>
    feedIds.has(source.id) && articleCrawlAllowsHost(new URL(source.websiteUrl).hostname),
  );
  if (!sources.length) return [];
  const { headlines, sourceErrors } = await loadRssSources(sources);
  if (sourceErrors.length) console.warn('[news-crawl] scheduled feed fetch failed', sourceErrors.map(error => error.sourceId));
  return headlines.map((headline, feedRank) => ({ ...headline, feedRank, publisher: publisherKey(headline.url) }));
}

export async function runNewsCrawl() {
  if (!articleCrawlerEnabled()) return { enabled: false as const };
  const dedicatedFeeds = loadCrawlFeedHeadlines().catch(() => {
    console.warn('[news-crawl] could not load configured collection feeds');
    return [];
  });
  const editions = await Promise.allSettled(['zh-CN', 'zh-TW', 'en-US'].map(async language => {
    const [sources, pushed] = await Promise.all([getAdminRssSources(language), loadPublicNewsPush(language)]);
    const key = homeNewsCacheKey(sources, language);
    const cached = await readHomeSnapshot(key);
    const snapshot = cached && !cached.stale ? cached.data
      : await refreshHomeSnapshot(key, sources, language).catch(error => {
        if (cached) return cached.data;
        if (!pushed.headlines.length) throw error;
        return {
          headlines: [], index: [], indexAvailable: false, sourceErrors: [],
          fetchedAt: new Date(pushed.latest).toISOString(),
        };
      });
    return mergePublicNewsPush(snapshot, pushed);
  }));
  const snapshots = editions.flatMap(edition => edition.status === 'fulfilled' ? [edition.value] : []);
  const dedicated = await dedicatedFeeds;
  if (!snapshots.length && !dedicated.length) throw new Error('No news editions or collection feeds available');
  const prioritized = new Set(snapshots.flatMap(snapshot =>
    rankHomeNews(snapshot.headlines, snapshot.index).filter(story => story.isHot)
      .flatMap(story => story.reports.map(report => report.url)),
  ));
  const candidates = [...snapshots.flatMap(snapshot => snapshot.headlines), ...dedicated];
  const batch = await crawlRecentArticles(candidates, undefined, prioritized);
  return { enabled: true as const, editions: snapshots.length, dedicatedCandidates: dedicated.length, ...batch };
}
