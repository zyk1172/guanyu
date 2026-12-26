import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import AuditCharts from '../components/AuditCharts';
import AnalysisResultView from '../components/AnalysisResult';
import { LanguageProvider } from '../components/LanguageProvider';
import { getDemoReport } from '../lib/demo-report';
import { buildReportReading } from '../lib/report-reading';
import { buildPrompt, buildCompactFallbackPrompt } from '../lib/prompts';
import type { DeepAnalysisResult } from '../lib/types';

function render(report: DeepAnalysisResult, originalContent?: string) {
  const reading = buildReportReading(report, { title: report.meta.title, originalContent });
  const html = renderToStaticMarkup(<LanguageProvider>
    <AnalysisResultView result={report} reading={reading} originalContent={originalContent} />
  </LanguageProvider>);
  return new JSDOM(html).window.document;
}

test('the report body and all three conclusion categories are readable before interaction', () => {
  const { report, originalContent } = getDemoReport();
  report.conclusionLayers.confirmed.push('第二项补充判断');
  const doc = render(report, originalContent);
  for (const id of ['brief', 'conclusion-layers', 'findings', 'scores', 'evidence', 'roadmap', 'web-verification', 'questions', 'risk']) {
    const chapter = doc.getElementById('report-' + id);
    assert.ok(chapter, id);
    assert.equal(chapter.closest('[hidden],details:not([open])'), null, id);
  }
  const overview = doc.getElementById('report-conclusion-layers')!;
  for (const group of Object.values(report.conclusionLayers)) assert.ok(overview.textContent.includes(group[0]));
  assert.doesNotMatch(overview.textContent, /其他判断/);
  assert.match(overview.textContent, /第二项补充判断/);
  assert.equal(overview.querySelector("button"), null);
  assert.equal(doc.querySelectorAll('.report-bars dt').length, 5);
  assert.deepEqual(Array.from(doc.querySelectorAll('.report-grade-plot strong'), node => node.textContent), ['0', '0', '2', '1', '0']);
  assert.match(doc.getElementById('report-stakeholders')!.textContent, /排班/);
  assert.equal(doc.querySelector('#report-evidence button[disabled]')?.textContent, '外部已核验 · 0');
  for (const control of doc.querySelectorAll('[aria-controls]')) {
    assert.ok(doc.getElementById(control.getAttribute('aria-controls')!));
  }
});

test('legacy introductions move exact duplicates with their citations and preserve the public excerpt boundary', () => {
  const { report, originalContent } = getDemoReport('en-US');
  report.keyFindings[0].content = 'This specific finding has a citation.';
  const doc = render(report, originalContent);
  const finding = doc.getElementById('report-findings')!;
  assert.ok(!doc.getElementById('report-brief')!.textContent.includes(report.keyFindings[0].content));
  assert.ok(finding.textContent.includes(report.keyFindings[0].content));
  assert.equal(finding.querySelector('blockquote')?.textContent, report.keyFindings[0].originalQuote);
  assert.equal(render(report).querySelector('blockquote'), null);
  assert.equal(doc.querySelectorAll('#report-conclusion').length, 1);
  assert.equal(doc.querySelectorAll('#report-brief .report-lead').length, 1);
});

test('empty evidence data does not create an all-zero chart or empty finding lists', () => {
  const { report } = getDemoReport();
  report.keyFindings = [];
  report.supportingEvidence = [];
  report.informationGaps = [];
  assert.equal(render(report).querySelector('.report-grade-plot,#report-findings,#report-gaps,#report-supporting'), null);
});

test('both prompt paths ask for a short opening while preserving qualifications and citations', () => {
  const { report, originalContent } = getDemoReport();
  for (const generate of [buildPrompt, buildCompactFallbackPrompt]) {
    const { user } = generate({ title: report.meta.title, source: report.meta.source, content: originalContent,
      mode: 'deep', reasoningDepth: 'medium', reportLanguage: 'zh-CN' });
    assert.match(user, /120 至 200 字/);
    assert.match(user, /逐字引文、来源、关键条件和证据限制必须保留/);
    assert.match(user, /"eventTimeline"/);
  }
});

test('background alone leaves an explicit verification warning without two empty source columns', () => {
  const { report } = getDemoReport();
  report.onlineVerification = {
    enabled: true, status: 'has_results', verifiedSources: [], pendingLeads: [], unableToConfirm: [],
    backgroundSources: [{ title: '问卷抽样方法', sourceType: 'guide', url: 'https://example.org/guide',
      verificationStatus: 'pending_verification', evidenceGrade: 'D', relevance: '只解释抽样方法', note: '' }],
  };
  const section = render(report).getElementById('report-web-verification')!;
  assert.match(section.textContent, /未找到可用于外部核验的可靠来源/);
  assert.match(section.textContent, /问卷抽样方法.*待核验/);
  assert.doesNotMatch(section.textContent, /当前无可靠条目|部分支持/);
});

test('stakeholder counts do not interpret nonempty prose as proof of a benefit', () => {
  const { report } = getDemoReport();
  report.stakeholderRelations[0].possibleBenefit = '无益，尚不能证实有人获利。';
  const doc = new JSDOM(renderToStaticMarkup(<AuditCharts report={report} detailed />)).window.document;
  assert.equal(doc.querySelector('a[href="#report-stakeholders"]')?.textContent, '各方 · 1');
  assert.doesNotMatch(doc.body.textContent, /可能受益方|成本承担方/);
  assert.equal(doc.querySelectorAll('.report-score-reason').length, 5);
});
