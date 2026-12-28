import { timingSafeEqual } from 'node:crypto';
import * as cheerio from 'cheerio';
import sharp from 'sharp';
import { privacyHmacHash } from './privacy-hash';
import { newsImageCandidates, newsImageUrl } from './news-image-core.mjs';
import { safeOutboundRequest } from './safe-outbound';

type RequestImage = typeof safeOutboundRequest;
type ImageTicket = { article: string; image: string; expires: number };
const HOURS = 6 * 3600_000;
const imageCache = new Map<string, { expires: number; data: Buffer | null }>();
const pending = new Map<string, Promise<Buffer>>();
const thumbnailWaiters = new Set<() => void>();
const THUMBNAIL_WORKERS = 6;
let activeThumbnails = 0;

export class NewsImageBusyError extends Error {}

async function reserveThumbnailSlot() {
  if (activeThumbnails < THUMBNAIL_WORKERS) {
    activeThumbnails++;
    return;
  }
  if (thumbnailWaiters.size >= THUMBNAIL_WORKERS) throw new NewsImageBusyError('image_busy');
  await new Promise<void>((resolve, reject) => {
    const start = () => {
      clearTimeout(timeout);
      thumbnailWaiters.delete(start);
      resolve();
    };
    const timeout = setTimeout(() => {
      thumbnailWaiters.delete(start);
      reject(new NewsImageBusyError('image_busy'));
    }, 5_000);
    thumbnailWaiters.add(start);
  });
}

function releaseThumbnailSlot() {
  const next = thumbnailWaiters.values().next().value;
  if (next) next();
  else activeThumbnails--;
}

export function newsImageHref(article: string, image = '', now = Date.now()) {
  const safeArticle = newsImageUrl(article), safeImage = newsImageUrl(image);
  if (!safeArticle) return undefined;
  const payload = Buffer.from(JSON.stringify({ article: safeArticle, image: safeImage, expires: (Math.floor(now / HOURS) + 2) * HOURS })).toString('base64url');
  return `/api/news/image?ticket=${payload}.${privacyHmacHash(`news-image:${payload}`)}`;
}
export function readImageTicket(ticket: string, now = Date.now()): ImageTicket {
  if (ticket.length > 13000) throw new Error('invalid_image_ticket');
  const [payload, signature, extra] = ticket.split('.');
  const expected = privacyHmacHash(`news-image:${payload}`);
  if (!payload || extra || !signature || signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new Error('invalid_image_ticket');
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString()) as ImageTicket;
  if (!Number.isFinite(data.expires) || data.expires <= now || data.expires > now + 2 * HOURS || newsImageUrl(data.article) !== data.article || (data.image && newsImageUrl(data.image) !== data.image)) throw new Error('invalid_image_ticket');
  return data;
}
export function coverFromHtml(html: string, url: string) {
  const $ = cheerio.load(html);
  if ($('#challenge-form, #captcha-form, #cf-challenge-running').length || /^(?:access denied|just a moment|404(?: not found)?|sign in|log in)[.!…]*$/i.test($('title').text().trim())) return [];
  const values: string[] = [];
  const add = (value: unknown) => {
    const image = newsImageUrl(value, url);
    if (image && !values.includes(image)) values.push(image);
  };
  const metaKeys = ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src'];
  for (const key of metaKeys) {
    $(`meta[property="${key}"], meta[name="${key}"]`).each((_, node) => add($(node).attr('content')));
  }
  $('link[rel="image_src"], link[itemprop="image"], meta[itemprop="image"]').each((_, node) => {
    add($(node).attr('href') || $(node).attr('content'));
  });
  $('script[type="application/ld+json"]').slice(0, 6).each((_, node) => {
    const raw = $(node).text();
    if (raw.length > 100_000) return;
    try {
      const data = JSON.parse(raw);
      const nodes = (Array.isArray(data) ? data : [data]).flatMap(item => [item, ...(Array.isArray(item?.['@graph']) ? item['@graph'] : [])]);
      for (const object of nodes.slice(0, 20)) {
        if (!/Article|Reportage|BlogPosting/i.test(String(object?.['@type'] || ''))) continue;
        for (const image of (Array.isArray(object.image) ? object.image : [object.image]).slice(0, 3)) {
          add(typeof image === 'string' ? image : image?.url || image?.contentUrl);
        }
      }
    } catch { /* Invalid publisher metadata does not block a text-only card. */ }
  });
  const candidates = $('article, [itemprop="articleBody"], .rm_txt_con, #rwb_zw, #articleContent, .article-content, .left_zw, .content_maincontent')
    .find('img, picture source, amp-img').slice(0, 10);
  for (const candidate of candidates) {
    if ($(candidate).closest('aside, nav, footer, [hidden], [class*="share" i], [class*="sharing" i], [class*="qrcode" i], [class*="recommend" i], [class*="related" i], [class*="download" i]').length) continue;
    for (const image of newsImageCandidates(candidate.attribs, url)) add(image.imageUrl);
  }
  return values.slice(0, 4);
}

export async function renderNewsImage(bytes: Buffer, original = false) {
  const raster = bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
    || bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    || /^GIF8[79]a/.test(bytes.subarray(0, 6).toString('ascii'))
    || (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP')
    || (bytes.subarray(4, 8).toString('ascii') === 'ftyp' && /avif|avis/.test(bytes.subarray(8, 32).toString('ascii')));
  if (!raster) throw new Error('not_raster_image');
  const image = sharp(bytes, { limitInputPixels: 8_000_000, animated: false });
  const metadata = await image.metadata();
  if (!['jpeg','png','webp','avif','heif','gif'].includes(metadata.format || '') || (metadata.width || 0) < 80 || (metadata.height || 0) < 50) throw new Error('not_news_image');
  if (original) {
    // Preserve the article aspect ratio for print and strip EXIF/XMP, including source URLs.
    return image.rotate().resize({ width: 1200, height: 900, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: 'white' }).jpeg({ quality: 86 }).toBuffer();
  }
  return image.rotate().resize({ width: 640, height: 360, fit: 'cover', withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
}

export async function fetchNewsThumbnail(ticket: ImageTicket, options: { request?: RequestImage; now?: number; original?: boolean; allowArticleFallback?: boolean } = {}) {
  const request = options.request || safeOutboundRequest, deadline = Date.now() + 12_000;
  const fetch = async (input: string, isImage: boolean) => {
    let url = input;
    for (let redirects = 0; redirects <= 3; redirects++) {
      const remaining = deadline - Date.now();if (remaining <= 0) throw new Error('image_timeout');
      const response = await request(url, { timeoutMs: Math.min(isImage ? 4_000 : 5_000, remaining), maxBytes: isImage ? 2500000 : 1200000, requireHttps: options.allowArticleFallback === false, headers: { 'User-Agent': 'Guanyu-News-Preview/1.0', Accept: isImage ? 'image/avif,image/webp,image/png,image/jpeg' : 'text/html,application/xhtml+xml' } });
      if ([301,302,303,307,308].includes(response.status)) {
        const next = newsImageUrl(response.headers.get('location'), url);
        if (!next || redirects === 3 || (options.allowArticleFallback === false && !next.startsWith('https://'))) throw new Error('image_redirect');url = next;continue;
      }
      if (response.status !== 200) throw new Error('image_unavailable');
      return { ...response, url };
    }
    throw new Error('image_redirect');
  };
  const resize = async (url: string) => {
    const response = await fetch(url, true);
    const type = response.headers.get('content-type') || '';
    if (type && !/^(?:image\/(?:jpeg|png|webp|avif|gif)|application\/octet-stream)(?:;|$)/i.test(type)) throw new Error('not_image');
    return renderNewsImage(response.body, options.original);
  };
  if (ticket.image && options.allowArticleFallback === false) return resize(ticket.image);
  if (ticket.image) { try { return await resize(ticket.image); } catch { /* Try the same article's declared cover, never an unrelated photo. */ } }
  const response = await fetch(ticket.article, false);
  if (!/^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(response.headers.get('content-type') || '')) throw new Error('not_html');
  const candidates = coverFromHtml(response.body.toString('utf8'), response.url).filter(image => image !== ticket.image);
  for (const image of candidates.slice(0, 3)) {
    try { return await resize(image); } catch { /* A missing photo is a normal text-only card. */ }
  }
  throw new Error('no_news_image');
}
export async function cachedNewsThumbnail(ticket: ImageTicket, options?: Parameters<typeof fetchNewsThumbnail>[1]) {
  const key = privacyHmacHash(`news-thumb:${options?.original ? "print" : "web"}:${ticket.article}:${ticket.image}`), cached = imageCache.get(key);
  if (cached && cached.expires > Date.now()) { if (!cached.data) throw new Error('no_news_image');return cached.data; }
  const current = pending.get(key);if (current) return current;
  const task = (async () => {
    await reserveThumbnailSlot();
    try {
      const data = await fetchNewsThumbnail(ticket, options);
      rememberThumbnail(key, data, 30 * 60_000);
      return data;
    } catch (error) {
      rememberThumbnail(key, null, 5 * 60_000);
      throw error;
    } finally {
      releaseThumbnailSlot();
    }
  })().finally(() => pending.delete(key));
  pending.set(key, task);return task;
}

function rememberThumbnail(key: string, data: Buffer | null, ttl: number) {
  if (imageCache.size >= 128) imageCache.delete(imageCache.keys().next().value!);
  imageCache.set(key, { data, expires: Date.now() + ttl });
}
