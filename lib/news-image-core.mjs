/** Only a candidate filter; the server still validates DNS and every redirect. */
export function newsImageUrl(value, base) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096) return '';
  try {
    const url = new URL(value, base);
    const host = url.hostname.toLowerCase();
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !host.includes('.') || /[\[\]:]/.test(host)
      || /(?:^|\.)(?:localhost|local|internal)$/.test(host) || /^(?:0|10|127|169\.254|192\.168|192\.0|198\.(?:18|19|51)|203\.0)\./.test(host)
      || /^172\.(?:1[6-9]|2\d|3[01])\./.test(host) || /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)
      || /^(?:22[4-9]|2[3-5]\d)\./.test(host) || /(?:tracking|rss[-_]?pixel|spacer|npr_generic|(?:^|[\/_-])(?:logo|avatar|qrcode|share)(?:[\/_\-.]|$))/i.test(url.pathname)
      || /\.(?:svg|ico)(?:$|\/)/i.test(url.pathname)) return '';
    url.hash = '';
    return url.toString();
  } catch { return ''; }
}

export function newsImageCandidates(attributes, base) {
  const width = Number(attributes.width);
  const height = Number(attributes.height);
  if ((width && width < 80) || (height && height < 50)) return [];
  const candidates = [];
  const add = (value, candidateWidth) => {
    const imageUrl = newsImageUrl(value, base);
    if (imageUrl && !candidates.some(candidate => candidate.imageUrl === imageUrl)) {
      candidates.push({ imageUrl, ...(candidateWidth > 0 ? { imageWidth: candidateWidth } : {}), ...(height > 0 ? { imageHeight: height } : {}) });
    }
  };
  for (const srcset of [attributes['data-srcset'], attributes.srcset]) {
    if (!srcset || srcset.length > 8192) continue;
    const variants = Array.from(srcset.matchAll(/(?:^|,\s*)([^\s]+)\s+(\d+(?:\.\d+)?)([wx])(?=\s*,|\s*$)/g)).slice(0, 12);
    variants.sort((a, b) => imageSizeDistance(a) - imageSizeDistance(b));
    for (const [, value, size, unit] of variants) add(value, unit === 'w' ? Number(size) : width);
  }
  for (const value of [attributes['data-src'], attributes['data-original'], attributes['data-lazy-src'], attributes['data-url'], attributes.src]) add(value, width);
  return candidates.slice(0, 4);
}

function imageSizeDistance([,, size, unit]) {
  return unit === 'w' ? Math.abs(Number(size) - 720) : Math.abs(Number(size) - 1) * 720;
}
