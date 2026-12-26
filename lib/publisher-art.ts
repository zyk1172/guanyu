// Static mastheads are shared by every article from this publisher. Match names
// too because historical reports often retained a label rather than a domain.
const editions: Array<[RegExp, string]> = [
  [/\bbbc\b|英国广播公司/i, 'bbc'],
  [/nytimes\.com|new york times|纽约时报/i, 'nyt'],
  [/theguardian\.com|the guardian|卫报/i, 'guardian'],
  [/\bnpr\b|美国国家公共广播/i, 'npr'],
  [/\bdw\b|德国之声/i, 'dw'],
  [/chinanews\.com|中国新闻网|中新网|china news service/i, 'cns'],
  [/people\.com\.cn|人民日报|人民网|people.s daily/i, 'people'],
  [/\brthk\b|香港电台/i, 'rthk'],
  [/dialogue[ .]earth|对话地球/i, 'dialogue'],
  [/the ?conversation/i, 'conversation'],
  [/carbon ?brief/i, 'carbon'],
];

export function publisherArt(source: string) {
  const label = source.trim().replace(/^https?:\/\//i, '').split(/[/?#]/)[0].trim();
  const key = editions.find(([pattern]) => pattern.test(label))?.[1];
  if (key) return { src: '/publishers/' + key + '.webp', label: '' };
  if (!label || /^(?:未知(来源)?|不详|unknown|手动输入|用户粘贴|观隅|guanyu|n\/a|—|-)$/i.test(label)) {
    return { src: '/publishers/guanyu.webp', label: '' };
  }
  return { src: '/publishers/press.webp', label };
}
