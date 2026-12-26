import { prisma } from './prisma';
import { privacyHmacHash } from './privacy-hash';
import { storyUrl } from './home-news-core';
import { HOME_NEWS_RETENTION_MS, type HomeHeadline } from './home-news-types';
import type { RssSource } from './rss-service';
import type { Snapshot } from './home-news-service';

export function browserFeedId(source: RssSource) {
  return source.region === 'custom' ? privacyHmacHash(source.id) : source.id;
}

// Bind the archive to the resolved feed, including edition and custom URL.
// Changing other subscriptions must not discard this feed's history.
function feedKey(source: RssSource) {
  return privacyHmacHash(JSON.stringify(['rss-history', source.id, source.feedUrl, source.name]));
}

function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase().trim();
}

function entries(sources: RssSource[], snapshot: Snapshot, now: number) {
  const observedAt = Date.parse(snapshot.fetchedAt);
  const keys = new Map(sources.map(source => [source.id, feedKey(source)]));
  return snapshot.headlines.flatMap(headline => {
    const key = keys.get(headline.sourceId);
    const date = Date.parse(headline.publishedAt);
    const postedAt = Number.isFinite(date) && date <= now + 300_000 ? date : observedAt;
    if (!key || !Number.isFinite(observedAt) || postedAt < now - HOME_NEWS_RETENTION_MS) return [];
    return [{
      feed: key, article: privacyHmacHash(storyUrl(headline.url)),
      title: normalize(headline.title), summary: normalize(headline.summary || ''),
      headline: JSON.stringify(headline), posted: new Date(postedAt), observed: new Date(observedAt),
    }];
  });
}

export async function archiveNews(sources: RssSource[], current: Snapshot, previous?: Snapshot) {
  const now = Date.now();
  const records = new Map<string, ReturnType<typeof entries>[number]>();
  for (const snapshot of previous ? [previous, current] : [current]) {
    for (const entry of entries(sources, snapshot, now)) {
      const key = entry.feed + entry.article;
      const old = records.get(key);
      // Undated headlines age out from their first observation, even on repeated syncs.
      if (old && old.posted < entry.posted) entry.posted = old.posted;
      records.set(key, entry);
    }
  }
  if (!records.size) return;
  const rows = JSON.stringify([...records.values()]);
  await prisma.$executeRaw`
    INSERT INTO "NewsHeadlineHistory" ("feedKey","articleKey","headline","title","summary","postedAt","observedAt")
    SELECT feed, article, headline, title, summary, posted, observed
    FROM jsonb_to_recordset(${rows}::jsonb)
      AS r(feed text, article text, headline text, title text, summary text, posted timestamp, observed timestamp)
    ORDER BY feed, article
    ON CONFLICT ("feedKey","articleKey") DO UPDATE SET
      "headline" = EXCLUDED."headline", "title" = EXCLUDED."title", "summary" = EXCLUDED."summary",
      "postedAt" = LEAST("NewsHeadlineHistory"."postedAt", EXCLUDED."postedAt"),
      "observedAt" = EXCLUDED."observedAt"
    WHERE EXCLUDED."observedAt" > "NewsHeadlineHistory"."observedAt"`;
}

export async function searchArchive(sources: RssSource[], query: string, snapshot?: Snapshot, now = Date.now()) {
  const needle = normalize(query);
  if (!needle || !sources.length) return [];
  const keys = sources.map(feedKey);
  const since = new Date(now - HOME_NEWS_RETENTION_MS);
  const matches = await prisma.$queryRaw<Array<{ article: string; headline: string; posted: Date; priority: boolean }>>`
    SELECT article, headline, posted, priority FROM (
      SELECT DISTINCT ON ("articleKey") "articleKey" AS article, headline, "postedAt" AS posted,
        strpos(title, ${needle}) > 0 AS priority
      FROM "NewsHeadlineHistory"
      WHERE "feedKey" = ANY(${keys}::text[]) AND "postedAt" >= ${since}
        AND (strpos(title, ${needle}) > 0 OR strpos(summary, ${needle}) > 0)
      ORDER BY "articleKey", priority DESC, "postedAt" DESC, "observedAt" DESC
    ) matches ORDER BY priority DESC, posted DESC, article
    LIMIT 80`;
  // Also support a still-valid snapshot produced before the archive migration.
  const byArticle = new Map(matches.map(row => [row.article, row]));
  if (snapshot) {
    for (const entry of entries(sources, snapshot, now)) {
      const priority = entry.title.includes(needle);
      if (!priority && !entry.summary.includes(needle)) continue;
      const existing = byArticle.get(entry.article);
      if (!existing || (priority && !existing.priority)) byArticle.set(entry.article, { ...entry, priority });
    }
  }
  return [...byArticle.values()]
    .sort((a, b) => Number(b.priority) - Number(a.priority) || b.posted.getTime() - a.posted.getTime())
    .slice(0, 80).map(row => JSON.parse(row.headline) as HomeHeadline);
}
