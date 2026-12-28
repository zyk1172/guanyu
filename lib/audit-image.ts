import { createHash } from 'node:crypto';
import { prisma } from './prisma';
import { newsImageUrl } from './news-image-core.mjs';
import { cachedNewsThumbnail } from './news-media';
import { RSS_SOURCE_CATALOG } from './rss-core.mjs';
import { publisherKey, storyUrl } from './home-news-core';
import { privacyHmacHash } from './privacy-hash';
import type { HomeHeadline } from './home-news-types';

type AuditSource = { id: string; auditResultJson: string };

function articleUrl(audit: AuditSource) {
  try {
    const report = JSON.parse(audit.auditResultJson);
    if (report.meta?.agentSuppliedContent === true) return '';
    return newsImageUrl(report.meta?.sourceUrl ?? report.meta?.source_url ?? report.sourceUrl ?? report.source_url);
  } catch { return ''; }
}

async function downloadArticleImage(article: string) {
  const publisher = publisherKey(article);
  const source = RSS_SOURCE_CATALOG.find(item => publisherKey(item.websiteUrl) === publisher);
  if (source?.headlineOnly) throw new Error('headline_only');
  // Only use an RSS hint from this article's own curated feed. Never accept an
  // arbitrary image URL from a viewer or an analysis model.
  const known = source && await prisma.newsHeadlineHistory.findMany({
    where: { articleKey: privacyHmacHash(storyUrl(article)) }, select: { headline: true }, take: 12,
  });
  const hint = known?.map(item => JSON.parse(item.headline) as HomeHeadline)
    .find(item => item.sourceId === source?.id && newsImageUrl(item.url) === article);
  return cachedNewsThumbnail({ article, image: newsImageUrl(hint?.imageUrl), expires: 0 }, { original: true });
}

// Use the database as a cross-instance lease. A crash releases the claim after
// 30 seconds. Late responses cannot overwrite another worker's successful save.
export async function ensureAuditImage(audit: AuditSource, download = downloadArticleImage) {
  const where = { auditId: audit.id };
  const existing = await prisma.auditImage.findUnique({ where });
  if (existing?.jpeg) return existing.jpeg;
  const article = articleUrl(audit);
  if (!article) return null;
  const now = new Date();
  if (existing && existing.retryAfter > now) return existing.retryAfter.getTime() - now.getTime() <= 30_000 ? 'pending' : null;
  if (!existing) {
    await prisma.auditImage.createMany({ data: [{ ...where, retryAfter: new Date(0) }], skipDuplicates: true });
  }
  const lease = new Date(now.getTime() + 30_000);
  const claim = await prisma.auditImage.updateMany({
    where: { ...where, jpeg: null, retryAfter: { lte: now } }, data: { retryAfter: lease },
  });
  if (!claim.count) return 'pending';
  const owned = { ...where, retryAfter: lease };
  try {
    const jpeg = await download(article);
    const digest = createHash('sha256').update(jpeg).digest('hex');
    const saved = await prisma.auditImage.updateMany({ where: owned, data: { jpeg: new Uint8Array(jpeg), digest } });
    return saved.count ? jpeg : 'pending';
  } catch {
    await prisma.auditImage.updateMany({ where: owned, data: { retryAfter: new Date(Date.now() + 6 * 3600_000) } });
    return null;
  }
}
