import { articleCrawlerEnabled, crawlRecentArticles } from './article-crawl';
import { rankHomeNews } from './home-news-core';
import { homeNewsCacheKey, readHomeSnapshot, refreshHomeSnapshot } from './home-news-service';
import { getAdminRssSources } from './rss-service';
import { loadPublicNewsPush, mergePublicNewsPush } from './news-push';

export async function runNewsCrawl() {
  if (!articleCrawlerEnabled()) return { enabled: false };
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
  if (!snapshots.length) throw new Error('No news editions available for collection');
  const prioritized = new Set(snapshots.flatMap(snapshot =>
    rankHomeNews(snapshot.headlines, snapshot.index).filter(story => story.isHot)
      .flatMap(story => story.reports.map(report => report.url)),
  ));
  await crawlRecentArticles(snapshots.flatMap(snapshot => snapshot.headlines), undefined, prioritized);
  return { enabled: true, editions: snapshots.length };
}
