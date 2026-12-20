import { evidenceUrl } from './report-evidence';
import { articleFromGuanyuExport } from './article-input';
import { eventKeywordSeed } from './event-query';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
const generic = new Set([
  'about', 'after', 'article', 'based', 'before', 'case', 'could', 'event', 'first', 'from', 'have', 'here',
  'latest', 'more', 'news', 'official', 'people', 'public', 'report', 'reports', 'said', 'should', 'some',
  'state', 'that', 'their', 'these', 'this', 'through', 'update', 'were', 'what', 'when', 'where', 'with',
  '本文', '来源', '新闻', '报道', '记者', '相关', '认为', '表示', '进行', '已经', '可以', '发布', '消息',
  '事件', '通报', '调查', '情况', '问题', '目前', '部门', '近日', '媒体', '相关方', '根据',
  '这些', '还有', '其中', '同时', '责任', '开始', '工作', '是否', '以后', '今年',
  '这是', '我们', '他们', '一个', '有关', '如果', '通过', '对于', '以及', '已经',
]);

function wordTerms(value: string) {
  const text = value.slice(0, 12_000).normalize('NFKC').toLowerCase().replace(/https?:\/\/\S+|\S+@\S+/gi, ' ');
  const result: string[] = [];
  let singleHan = '';
  for (const { segment, isWordLike } of segmenter.segment(text)) {
    if (isWordLike && /^\p{Script=Han}$/u.test(segment)) {
      singleHan += segment;
      const characters = [...singleHan].slice(-3);
      singleHan = characters.join('');
      for (const size of [2, 3]) {
        const phrase = characters.slice(-size).join('');
        if (characters.length >= size && !generic.has(phrase)) result.push(phrase);
      }
    } else {
      singleHan = '';
      if (isWordLike && !generic.has(segment) && (/^\p{Script=Han}{2,}$/u.test(segment) || /^\p{L}[\p{L}\d]{3,}$/u.test(segment))) {
        result.push(segment);
      }
    }
  }
  return result;
}

export function articleSearchKeywords(title: string, original: string) {
  const seed = eventKeywordSeed(title, original).replace(/https?:\/\/\S+|\S+@\S+/g, '').trim();
  if (!seed) return '';
  const counts = new Map<string, number>();
  for (const term of wordTerms(original.slice(0, 1600))) {
    if (!seed.toLowerCase().includes(term)) counts.set(term, (counts.get(term) || 0) + 1);
  }
  const weight = ([term, count]: [string, number]) => count + (/^\p{Script=Han}{3,}$/u.test(term) ? 3 : 0);
  const details = [...counts].filter(([, count]) => count >= 2).sort((a, b) => weight(b) - weight(a))
    .slice(0, 5).map(([term]) => term);
  return [seed, ...details].join(' ').slice(0, 130);
}

/** A conservative topic check against retrieved text, independent of the model's labels. */
export function articleSourceRelevance(title: string, original: string, extra = '') {
  const input = articleFromGuanyuExport(original);
  const anchorTitle = input?.title || title;
  const titleTerms = new Set(wordTerms(anchorTitle));
  const contextTerms = new Set(wordTerms([anchorTitle, (input?.content || original).slice(0, 10_000), extra].join('\n')));
  return (evidence: string) => {
    const overlap = [...new Set(wordTerms(evidence))].filter(term => contextTerms.has(term));
    if (overlap.length < 2) return false;
    if (overlap.some(term => titleTerms.has(term))) return true;
    if (overlap.some(term => /^\p{Script=Han}{3,}$/u.test(term))) return true;
    return overlap.length >= 3;
  };
}

type RecordItem = Record<string, unknown>;
const record = (value: unknown): RecordItem => value && typeof value === 'object' && !Array.isArray(value) ? value as RecordItem : {};
const text = (value: unknown) => typeof value === 'string' ? value : '';

/** Hide irrelevant legacy cards on read/export without editing reports in storage. */
export function filterSavedOnlineSources(report: RecordItem, article: { title?: string; originalContent?: string; newsSummary?: string }) {
  const name = ['onlineVerification', 'online_verification', 'web_verification'].find(key => report[key]);
  if (!name) return report;
  const original = article.originalContent || article.newsSummary || '';
  if (!original.trim() && !article.title?.trim()) return report;
  const relevant = articleSourceRelevance(article.title || '', original);
  const online = { ...record(report[name]) };
  const reviewedUrls = new Set<string>();
  const acceptedUrls = new Set<string>();
  for (const names of [
    ['verifiedSources', 'verified_sources'],
    ['backgroundSources', 'background_sources'],
    ['pendingLeads', 'pending_leads', 'leads_to_verify'],
  ]) {
    for (const key of names) {
      const originalGroup = online[key];
      if (!Array.isArray(originalGroup)) continue;
      online[key] = originalGroup.flatMap(raw => {
        const entry = record(raw);
        const url = evidenceUrl(entry.url);
        if (!url) return [];
        reviewedUrls.add(url);
        if (!relevant([entry.title, entry.note, entry.excerpt, entry.snippet].map(text).join(' '))) return [];
        acceptedUrls.add(url);
        if (key === 'verifiedSources' || key === 'verified_sources') return [entry];
        return [{ ...entry, verificationStatus: 'pending_verification', verification_status: 'pending_verification', evidenceGrade: 'D', evidence_grade: 'D' }];
      });
    }
  }
  if (online.status === 'has_results' && !acceptedUrls.size) online.status = 'no_reliable_sources';
  const result = { ...report, [name]: online };
  for (const key of ['keyFindings', 'key_findings', 'mainNarrativeIssues']) {
    const findings = report[key];
    if (!Array.isArray(findings)) continue;
    result[key] = findings.map(raw => {
      const finding = record(raw);
      const urls = finding.sourceUrls ?? finding.source_urls;
      if (!Array.isArray(urls)) return raw;
      const references = urls.filter(value => {
        const url = evidenceUrl(value);
        return url && (!reviewedUrls.has(url) || acceptedUrls.has(url));
      });
      if (references.length === urls.length) return raw;
      return {
        ...finding, sourceUrls: references, source_urls: references,
        ...(!references.length && ['externally_verified', 'partially_supported', '已核验', '部分核验', '部分支持'].includes(text(finding.verificationStatus ?? finding.verification_status))
          ? { verificationStatus: 'pending_verification', verification_status: 'pending_verification' } : {}),
      };
    });
  }
  return result;
}
