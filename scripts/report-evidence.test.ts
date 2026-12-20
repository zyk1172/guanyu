import assert from 'node:assert/strict';
import test from 'node:test';
import { evidenceUrl, normalizeEvidenceReferences } from '../lib/report-evidence';
import { normalizeReportTimeline } from '../lib/report-timeline';
import { articleFromGuanyuExport } from '../lib/article-input';
import { articleSearchKeywords, articleSourceRelevance } from '../lib/report-source-relevance';
import { ownerAuditDto, publicAuditDto } from '../lib/audit-dto';
import { buildReportExport, renderMarkdownExport } from '../lib/report-export-content';
import { buildReportReading, normalizeReaderArticle } from '../lib/report-reading';
import { hasUnexpectedReportProse } from '../lib/report-language-core.mjs';

test('Guanyu Markdown reuses the original article and never treats obsolete references as evidence', () => {
  const title = '谁给病猪盖上了合格章';
  const originalContent = [
    title, '2026-12-16 09:34',
    '哈尔滨市联合调查组通报，已对涉事生猪屠宰厂开展调查。评论讨论病猪屠宰与肉品检疫，追问病猪及屠宰产品流向。',
    '文章另提到哈尔滨的合格证和涉事屠宰厂的监管记录。',
  ].join('\n');
  const oldLinks = [
    { title: '翻译工具汇总', url: 'https://forum.example/translation', note: '支持文本和图片翻译', verificationStatus: 'partially_supported' },
    { title: '魔兽世界法师的食谱', url: 'https://games.example/guide', note: '相关职业装备获取方法', verificationStatus: 'partially_supported' },
  ];
  const official = { title: '哈尔滨通报宰销濒死猪肉事件', url: 'https://news.example/notice', note: '哈尔滨市联合调查组通报已控制相关责任人。' };
  const exported = [
    '# 旧审读标题', '## 参考来源', ...oldLinks.map(link => link.title),
    '观隅 · v1 · 2026年12月20日 · 观隅九镜审读法', '## 17. 附录：新闻原文', originalContent,
  ].join('\n\n');
  const imported = articleFromGuanyuExport(exported);
  assert.equal(imported?.content, originalContent);
  assert.equal(imported?.title, title);
  assert.match(articleSearchKeywords(title, originalContent), /哈尔滨/);
  const relevant = articleSourceRelevance(title, exported);
  assert.ok(relevant(official.title + official.note));
  assert.ok(oldLinks.every(link => !relevant(link.title + link.note)));

  const stale = { title, originalContent, auditResultJson: JSON.stringify({
    onlineVerification: { enabled: true, status: 'has_results', verifiedSources: [], backgroundSources: oldLinks, pendingLeads: [] },
    keyFindings: [{ title: '虚构部分支持', sourceUrls: [oldLinks[0].url], verificationStatus: 'partially_supported' }],
  }) };
  const corrected = JSON.parse(ownerAuditDto(stale).auditResultJson);
  assert.deepEqual(corrected.onlineVerification.backgroundSources, []);
  assert.equal(corrected.onlineVerification.status, 'no_reliable_sources');
  assert.equal(corrected.keyFindings[0].verificationStatus, 'pending_verification');
  assert.ok(stale.auditResultJson.includes(oldLinks[0].url));
});

test('only exact article excerpts and supplied HTTP sources become evidence references', () => {
  const result = normalizeEvidenceReferences({ originalQuote: 'The survey covered 200 people.', sourceUrls: ['https://example.com/data#table', 'https://invented.example/claim', 'javascript:alert(1)'] }, 'Article: The survey covered\n200 people. Details follow.', [{ url: 'https://example.com/data' }]);
  assert.equal(result.originalQuote, 'The survey covered 200 people.');
  assert.deepEqual(result.sourceUrls, ['https://example.com/data']);
  assert.equal(normalizeEvidenceReferences({ originalQuote: 'The survey proves causation.' }, 'The survey covered 200 people.', []).originalQuote, undefined);
});

test('legacy reports have no fabricated references and unsafe URLs are rejected', () => {
  assert.deepEqual(normalizeEvidenceReferences({}, '', []), { originalQuote: undefined, sourceUrls: [] });
  for (const value of ['data:text/html,x', 'file:///tmp/a', 'https://user:password@example.com/a', 'not a URL']) assert.equal(evidenceUrl(value), null);
});

test('original quotations retain their source language without bypassing narrative language checks', () => {
  assert.equal(hasUnexpectedReportProse({ newsSummary: 'Summary', keyFindings: [{ originalQuote: '原文保留中文引语，不应翻译。' }] }, 'en-US'), false);
  assert.equal(hasUnexpectedReportProse({ newsSummary: '摘要不应为中文' }, 'en-US'), true);
});

test('private source excerpts remain visible to owners but are removed from public DTOs', () => {
  const audit = { isSourcePublic: false, originalContent: 'private source', auditResultJson: JSON.stringify({ keyFindings: [{ title: 'Finding', originalQuote: 'private source' }] }) };
  assert.equal(JSON.parse(publicAuditDto(audit).auditResultJson).keyFindings[0].originalQuote, undefined);
  assert.equal(JSON.parse(ownerAuditDto(audit).auditResultJson).keyFindings[0].originalQuote, 'private source');
  assert.equal(JSON.parse(publicAuditDto({ ...audit, isSourcePublic: true }).auditResultJson).keyFindings[0].originalQuote, 'private source');
  const damaged = { ...audit, auditResultJson: '{"originalQuote":"private source",' };
  assert.equal(publicAuditDto(damaged).auditResultJson, 'null');
  assert.equal(ownerAuditDto(damaged).auditResultJson, damaged.auditResultJson);
});

const articleReport = {
  meta: { sourceUrl: 'https://publisher.example/article' },
  newsSummary: 'The department published the survey findings.',
  keyFindings: [{
    title: 'Who answered the survey',
    content: 'Of the survey respondents, 60% supported the proposal.',
    originalQuote: 'The survey covered 200 people.',
    sourceUrls: ['https://evidence.example/data.pdf/#page=5', 'https://evidence.example/lead', 'https://invented.example/'],
  }],
  onlineVerification: {
    verifiedSources: [{
      url: 'https://evidence.example/data.pdf', title: 'Survey results', sourcePage: '3',
      retrievedAs: 'page', excerpt: 'Support among survey respondents was 60%.',
    }],
    backgroundSources: [{
      url: 'https://evidence.example/lead', title: 'Survey results in search',
      retrievedAs: 'search', excerpt: 'An unconfirmed snippet.',
    }],
  },
  readerArticle: {
    headline: 'What the 60% in the survey actually describes',
    paragraphs: [
      { text: 'The published survey sheds light on the proposal.', findings: [] },
      { text: 'Support reached 60% among the people who responded.', findings: [1] },
      { text: 'The group who answered matters when reading the result.', findings: [] },
    ],
  },
};
const article = { title: 'Survey results released', originalContent: 'The survey covered 200 people.' };

test('reader paragraphs show and export the same traceable evidence, including a saved page locator', () => {
  const reading = buildReportReading(articleReport, article);
  assert.equal(reading.headline, articleReport.readerArticle.headline);
  assert.equal(reading.originalUrl, 'https://publisher.example/article');
  const [finding] = reading.paragraphs[1].evidence;
  assert.equal(finding.originalQuote, article.originalContent);
  assert.deepEqual(finding.sources.map(source => [source.kind, source.page, source.excerpt]), [
    ['page', '3', 'Support among survey respondents was 60%.'],
    ['search', undefined, undefined],
  ]);

  const report = buildReportExport({
    ...article, id: 'reading', source: 'Public department', publishedAt: '',
    auditResultJson: JSON.stringify(articleReport), newsSummary: articleReport.newsSummary,
    modelName: '', reasoningDepth: '', createdAt: new Date('2026-11-25T00:00:00Z'),
    reportLanguage: 'en-US', reportVersion: 1,
  });
  const markdown = renderMarkdownExport(report);
  const [firstSection, notes] = markdown.split('## 1. Sources and evidence');
  assert.equal(report.title, reading.headline);
  assert.match(firstSection, /## The story/);
  assert.match(firstSection, /Support reached 60%/);
  assert.match(firstSection, /\[1\]/);
  assert.doesNotMatch(firstSection, /data\.pdf|^> /m);
  assert.match(notes, /data\.pdf#page=3/);
  assert.match(notes, /Page 3/);
  assert.match(notes, /Search lead/);
  assert.doesNotMatch(markdown, /invented\.example|An unconfirmed snippet/);
});

test('invalid reader prose falls back to the saved summary and findings', () => {
  for (const paragraph of [
    { text: 'Support reached 90% among those who answered.', findings: [1] },
    { text: 'Support was recorded among those who answered.', findings: [4] },
    { text: 'The report reads “The survey covered 200 people.”', findings: [1] },
  ]) {
    const invalid = {
      ...articleReport.readerArticle,
      paragraphs: [articleReport.readerArticle.paragraphs[0], paragraph, articleReport.readerArticle.paragraphs[2]],
    };
    assert.equal(normalizeReaderArticle(invalid, articleReport, article.originalContent), undefined);
    const reading = buildReportReading({ ...articleReport, readerArticle: invalid }, article);
    assert.equal(reading.paragraphs[0].text, articleReport.newsSummary);
    assert.equal(reading.paragraphs[1].evidence[0].originalQuote, article.originalContent);
  }

  const duplicated = buildReportReading({ ...articleReport, readerArticle: undefined, newsSummary: articleReport.keyFindings[0].content }, article);
  assert.equal(duplicated.paragraphs.length, 1);
  assert.equal(duplicated.paragraphs[0].evidence[0].originalQuote, article.originalContent);
});

test('public reading serves the story and source links without the hidden original excerpt', () => {
  const audit = { ...article, isSourcePublic: false, auditResultJson: JSON.stringify(articleReport) };
  const publicAudit = publicAuditDto(audit);
  const reading = buildReportReading(JSON.parse(publicAudit.auditResultJson), publicAudit);
  assert.equal(reading.headline, articleReport.readerArticle.headline);
  assert.equal(reading.originalUrl, undefined);
  assert.equal(reading.paragraphs[1].evidence[0].originalQuote, undefined);
  assert.equal(reading.paragraphs[1].evidence[0].sources[0].page, '3');
  const legacy = publicAuditDto({
    ...audit,
    auditResultJson: JSON.stringify({ meta: { source_url: 'https://publisher.example/archived' } }),
  });
  assert.equal(buildReportReading(JSON.parse(legacy.auditResultJson), legacy).originalUrl, undefined);
});
test('event timeline keeps only dated events with excerpts from observed public sources', () => {
  const links = ['https://example.com/report', 'https://example.com/notice'];
  const observed = [
    { url: links[0], title: 'Report', snippet: 'The investigation opened in December.' },
    { url: links[0], title: 'Report', snippet: 'Different excerpt from an overlapping search.' },
    { url: links[1], title: 'Notice', snippet: 'The department issued its notice on December 19.', publishedAt: '2026-12-19T01:00:00Z' },
  ];
  const entry = (date: string, url: string, evidenceQuote: string) => ({
    date, title: 'Investigation update', summary: 'The investigation was announced.', status: 'reported',
    sources: [{ url, evidenceQuote }],
  });
  const asOf = '2026-12-20T00:00:00Z';
  const result = normalizeReportTimeline([
    entry('2026-12-19', links[1], observed[2].snippet),
    entry('2026-12', links[0], observed[0].snippet),
    entry('2026-12-02', 'https://example.com/unobserved', observed[0].snippet),
    entry('2026-12-03', links[0], 'This statement was never present in the excerpt.'),
    entry('2026-11-31', links[0], observed[0].snippet),
    entry('2026-12-25', links[1], observed[2].snippet),
  ], observed, asOf, true);

  assert.equal(result?.status, 'available');
  assert.deepEqual(result?.entries.map(item => item.date), ['2026-12', '2026-12-19']);
  assert.deepEqual(result?.entries[1].sources, [{ url: links[1], title: 'Notice', publishedAt: '2026-12-19' }]);
  assert.doesNotMatch(JSON.stringify(result), /evidenceQuote/);
  assert.equal(normalizeReportTimeline([], [], asOf, false)?.status, 'unavailable');
  assert.equal(normalizeReportTimeline([], [], asOf, true)?.status, 'insufficient');
  assert.equal(normalizeReportTimeline(null, observed, asOf, true), undefined);
});
