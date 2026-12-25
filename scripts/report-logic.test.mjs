import assert from 'node:assert/strict';
import test from 'node:test';

import { extractPublishedDate } from '../lib/publishedDate.mjs';
import { computeReadWorthCore } from '../lib/read-worth-core.mjs';
import { isSuperAdminIdentity } from '../lib/admin-core.mjs';
import { AUDIENCE_THEME_OPTIONS, getAudienceThemeConfig, normalizeAudienceTheme } from '../lib/audience-theme-core.mjs';
import { buildTavilySearchRequest, normalizeTavilySearchResponse } from '../lib/tavily-core.mjs';
import { buildSerperSearchRequest, normalizeSerperSearchResponse } from '../lib/serper-core.mjs';
import { getUiText, normalizeUiLanguage, UI_LANGUAGE_OPTIONS } from '../lib/ui-language-core.mjs';
import { getPaymentMethodLabel, isSupportedPaymentMethod, normalizePaymentReference } from '../lib/payment-core.mjs';
import { buildPendingPaymentDetails } from '../lib/payment-notification-core.mjs';
import { buildReportLanguageSystemGuard, hasUnexpectedChineseReportProse } from '../lib/report-language-core.mjs';
import { getPaymentPackageDefinition } from '../lib/payment-package-core.mjs';
import { calculateProAccessExpiry } from '../lib/pro-access-core.mjs';
import { mergeAdminRecipientEmails } from '../lib/admin-recipient-core.mjs';
import {
  getAnalysisTimeoutMs,
  getModelOutputTokenBudget,
  getReasoningDepthInstruction,
} from '../lib/reasoning-depth-core.mjs';
import { buildReportCompletionEmail } from '../lib/report-email-core.mjs';
import { buildReportReadyEmail, buildTransactionalEmail, buildVerificationEmail } from '../lib/transactional-email-core.mjs';
import { applyModelSourceCleanup, numberSourceLines } from '../lib/source-content-cleanup.mjs';
import { EXPORT_LANGUAGES, exportCopy, exportFieldLabel, exportLocalizedValue, getExportBrand } from '../lib/export-language-core.mjs';
import {
  DEFAULT_RSS_FEED_IDS,
  RSS_SOURCE_CATALOG,
  getEffectiveRssSourceConfig,
  normalizeRssSourceConfig,
  parseRssXml,
  validateCustomRssUrl,
} from '../lib/rss-core.mjs';
import {
  formatEvidenceGrade,
  formatJudgmentType,
  formatMaterialType,
  formatPriority,
  formatSpeculationRisk,
  formatUnconfirmedItem,
  formatVerificationStatus,
  getReadWorthAnimationTokens,
  getReportText,
} from '../lib/report-display-core.mjs';
import { getBrandIdentity } from '../lib/brand-core.mjs';
import {
  getLanguageRepairErrorMessage,
  hasUnexpectedReportProse,
} from '../lib/report-language-core.mjs';
import { createCaptchaText, isCaptchaTextSafe } from '../lib/captcha-core.mjs';
import { reportFilename, encodedFilename } from '../lib/report-filename.mjs';
import { directMailReceipt, getEmailProviderPlan, smtpDeliveryFailure } from '../lib/email-delivery-core.mjs';
import { buildAiCompletionPrompt, completionArticleMarkdown, readCompletionArticle } from '../lib/ai-completion-core.mjs';
import { buildGuanyuCardFallback, buildGuanyuCardPrompt, parseGuanyuCardContent } from '../lib/guanyu-card-core.mjs';
import { applyManualVerification } from '../lib/manual-verification-core.mjs';
import { shouldBootstrapRuntimeSchema } from '../lib/runtime-schema-core.mjs';
import { hashPassword, verifyPassword } from '../lib/password-core.mjs';
import { createHash } from 'node:crypto';
import {
  ACTIVE_ANALYSIS_JOB_STORAGE_KEY,
  getAnalysisJobResolution,
  getVerificationRoadmapStorageKey,
  normalizeActiveAnalysisJobId,
} from '../lib/analysis-job-client-core.mjs';

test('extracts People Daily body date before unrelated old dates', () => {
  const html = `
    <html>
      <head><meta name="date" content="2013-07-17"></head>
      <body>
        <div>《人民日报》（2026年06月29日 第 06 版）</div>
        <article>这是一篇新闻正文，包含足够文本用于测试。</article>
      </body>
    </html>
  `;

  const result = extractPublishedDate(html, '人民日报');

  assert.equal(result.publishedAt, '2026-06-29');
  assert.equal(result.publishedAtSource, 'body_people_daily_format');
  assert.equal(result.publishedAtConfidence, 'high');
});

test('manual published date has highest priority', () => {
  const html = `
    <html>
      <head>
        <script type="application/ld+json">{"datePublished":"2026-06-29"}</script>
      </head>
      <body>《人民日报》（2026年06月29日 第 06 版）</body>
    </html>
  `;

  const result = extractPublishedDate(html, '人民日报', '2026-06-28');

  assert.equal(result.publishedAt, '2026-06-28');
  assert.equal(result.publishedAtSource, 'user_input');
  assert.equal(result.publishedAtConfidence, 'high');
});

test('extracts publication dates from common US and European metadata formats', () => {
  const cases = [
    ['July 3, 2026', '2026-07-03'],
    ['3 July 2026', '2026-07-03'],
    ['3 juillet 2026', '2026-07-03'],
    ['3. Juli 2026', '2026-07-03'],
    ['3 de julio de 2026', '2026-07-03'],
    ['3 luglio 2026', '2026-07-03'],
  ];

  for (const [rawDate, expected] of cases) {
    const html = `<html><head><meta name="parsely-pub-date" content="${rawDate}"></head><body><article>Test article body.</article></body></html>`;
    const result = extractPublishedDate(html);
    assert.equal(result.publishedAt, expected, rawDate);
    assert.equal(result.publishedAtSource, 'meta_pubdate');
  }
});

test('prefers JSON-LD article publication dates over generic metadata', () => {
  const html = `
    <html><head>
      <meta name="parsely-pub-date" content="July 2, 2026">
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"NewsArticle","datePublished":"2026-07-03T10:30:00Z"}</script>
    </head><body><article>Test article body.</article></body></html>
  `;
  const result = extractPublishedDate(html);
  assert.equal(result.publishedAt, '2026-07-03');
  assert.equal(result.publishedAtSource, 'json_ld');
});

test('reading utility sets a neutral tier independently from evidence quality', () => {
  const highUtility = {
    publicImportance: 90,
    informationGain: 82,
    uniqueness: 78,
    explanatoryDepth: 76,
    actionability: 70,
    informationDensity: 72,
  };
  const lowEvidence = { credibility: 32, informationCompleteness: 40, narrativeBias: 75, evidenceStrength: 28, speculationRisk: 82 };
  const deep = computeReadWorthCore({ scores: lowEvidence, readingUtility: highUtility, hasSufficientMaterial: true });
  assert.equal(deep.label, '深度阅读');
  assert.equal(deep.evidencePosture, 'lead_reference');

  const lowUtility = {
    publicImportance: 25,
    informationGain: 28,
    uniqueness: 20,
    explanatoryDepth: 30,
    actionability: 24,
    informationDensity: 35,
  };
  const highEvidence = { credibility: 88, informationCompleteness: 82, narrativeBias: 20, evidenceStrength: 86, speculationRisk: 18 };
  const limited = computeReadWorthCore({ scores: highEvidence, readingUtility: lowUtility, hasSufficientMaterial: true });
  assert.equal(limited.label, '有限参考');
  assert.equal(limited.evidencePosture, 'fact_reference');

  const insufficient = computeReadWorthCore({ scores: highEvidence, hasSufficientMaterial: false });
  assert.equal(insufficient.label, '材料不足');
  assert.equal(insufficient.evidencePosture, 'insufficient_material');
});

test('background analysis resumes from a stored job and prioritizes an available report', () => {
  assert.equal(ACTIVE_ANALYSIS_JOB_STORAGE_KEY, 'guanyu.active-analysis-job-id');
  assert.equal(normalizeActiveAnalysisJobId(' job_123 '), 'job_123');
  assert.equal(normalizeActiveAnalysisJobId(''), null);
  assert.equal(normalizeActiveAnalysisJobId('bad value'), null);

  assert.deepEqual(
    getAnalysisJobResolution({ status: 'failed', auditId: 'audit_ready', error: 'stale failure text' }),
    { kind: 'completed', auditId: 'audit_ready' }
  );
  assert.deepEqual(
    getAnalysisJobResolution({ status: 'failed', error: 'provider failed' }),
    { kind: 'failed', error: 'provider failed' }
  );
  assert.deepEqual(getAnalysisJobResolution({ status: 'running' }), { kind: 'pending' });
});

test('runtime schema bootstrap is opt-in so ordinary serverless requests never run DDL', () => {
  assert.equal(shouldBootstrapRuntimeSchema(undefined), false);
  assert.equal(shouldBootstrapRuntimeSchema('false'), false);
  assert.equal(shouldBootstrapRuntimeSchema('true'), true);
});

test('legacy account passwords can log in once and are marked for scrypt upgrade', async () => {
  const password = 'existing-account-password';
  const legacyHash = createHash('sha256').update(password).digest('hex');
  assert.deepEqual(await verifyPassword(password, legacyHash), { valid: true, needsUpgrade: true });
  assert.deepEqual(await verifyPassword('wrong-password', legacyHash), { valid: false, needsUpgrade: false });

  const upgradedHash = await hashPassword(password);
  assert.match(upgradedHash, /^scrypt\$/);
  assert.deepEqual(await verifyPassword(password, upgradedHash), { valid: true, needsUpgrade: false });
  assert.deepEqual(await verifyPassword('x'.repeat(1025), upgradedHash), { valid: false, needsUpgrade: false });
  await assert.rejects(() => hashPassword('x'.repeat(1025)), /1024/);
});

test('verification roadmap uses a per-report session key for restored search actions', () => {
  assert.equal(
    getVerificationRoadmapStorageKey('audit_abc', 2),
    'guanyu.verification-roadmap.audit_abc.2'
  );
  assert.equal(getVerificationRoadmapStorageKey('', 2), null);
  assert.equal(getVerificationRoadmapStorageKey('audit_abc', -1), null);
});

test('tavily request uses basic search by default to preserve free credits', () => {
  const request = buildTavilySearchRequest('  观隅 联网核验  ', 8);

  assert.deepEqual(request, {
    query: '观隅 联网核验',
    search_depth: 'basic',
    max_results: 8,
    include_answer: false,
    include_raw_content: false,
  });
});

test('tavily response normalizes official results without leaking raw payload shape', () => {
  const sources = normalizeTavilySearchResponse({
    results: [
      { title: '来源 A', url: 'https://example.com/a', content: '摘要 A', raw_content: '很长的原文' },
      { title: '', url: 'https://example.com/b', content: '摘要 B' },
      { title: '来源 C', url: '', content: '摘要 C' },
    ],
  });

  assert.deepEqual(sources, [
    { title: '来源 A', url: 'https://example.com/a', snippet: '摘要 A' },
  ]);
});

test('serper request and response normalize google-style results', () => {
  assert.deepEqual(buildSerperSearchRequest('  观隅  核验  ', 12), {
    q: '观隅 核验',
    num: 10,
    gl: 'cn',
    hl: 'zh-cn',
  });

  const sources = normalizeSerperSearchResponse({
    organic: [
      { title: '结果 A', link: 'https://example.com/a', snippet: '摘要 A' },
      { title: '', link: 'https://example.com/b', snippet: '摘要 B' },
    ],
    news: [
      { title: '新闻 C', link: 'https://example.com/c', snippet: '摘要 C' },
    ],
  });

  assert.deepEqual(sources, [
    { title: '结果 A', url: 'https://example.com/a', snippet: '摘要 A' },
    { title: '新闻 C', url: 'https://example.com/c', snippet: '摘要 C' },
  ]);
});

test('serper uses English locale for English report searches', () => {
  assert.deepEqual(buildSerperSearchRequest('news verification', 5, 'en-US'), {
    q: 'news verification',
    num: 5,
    gl: 'us',
    hl: 'en',
  });
});

test('super admin identity supports role and scoped env allow-list', () => {
  assert.equal(isSuperAdminIdentity({ id: 'u1', email: 'owner@example.com', role: 'super_admin' }, {}), true);
  assert.equal(isSuperAdminIdentity({ id: 'u2', email: 'Root@Example.com' }, { SUPER_ADMIN_EMAILS: 'root@example.com, admin@example.com' }), true);
  assert.equal(isSuperAdminIdentity({ id: 'u3', email: 'user@example.com' }, { SUPER_ADMIN_IDS: 'u3' }), true);
  assert.equal(isSuperAdminIdentity({ id: 'u4', email: 'user@example.com' }, { SUPER_ADMIN_EMAILS: 'other@example.com' }), false);
});

test('audience themes normalize to productized age-group options', () => {
  assert.deepEqual(AUDIENCE_THEME_OPTIONS.map((item) => item.value), ['teen', 'youth', 'mature', 'senior']);
  assert.equal(normalizeAudienceTheme('senior'), 'senior');
  assert.equal(normalizeAudienceTheme('unknown'), 'youth');
  assert.equal(normalizeAudienceTheme(undefined), 'youth');
});

test('senior audience theme reduces visible report complexity', () => {
  const senior = getAudienceThemeConfig('senior');
  const youth = getAudienceThemeConfig('youth');

  assert.equal(senior.readingGuide, true);
  assert.equal(senior.detailLimit < youth.detailLimit, true);
  assert.equal(senior.motion, 'reduced');
});

test('UI language preferences expose the full supported locale set without Chinese fallback', () => {
  assert.deepEqual(UI_LANGUAGE_OPTIONS.map((item) => item.value), ['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'de-DE', 'it-IT']);
  assert.equal(normalizeUiLanguage('en-US'), 'en-US');
  assert.equal(normalizeUiLanguage('de-DE'), 'de-DE');
  assert.equal(normalizeUiLanguage('ja-JP'), 'ja-JP');
  assert.equal(normalizeUiLanguage('unsupported'), 'zh-CN');
  assert.equal(getUiText('en-US', 'nav.home'), 'Home');
  assert.equal(getUiText('en-US', 'language.interfaceLanguage'), 'Interface language');
  assert.equal(getUiText('zh-TW', 'nav.home'), '首頁');
  assert.equal(getUiText('ja-JP', 'nav.home'), 'ホーム');
  assert.equal(getUiText('ko-KR', 'nav.home'), '홈');
  assert.equal(getUiText('de-DE', 'nav.home'), 'Startseite');
  assert.equal(getUiText('it-IT', 'nav.home'), 'Home');
  assert.match(getUiText('ja-JP', 'footer.rights', '').replace('{brand}', 'X'), /全著作権所有/);
  assert.match(getUiText('ko-KR', 'footer.rights', '').replace('{brand}', 'X'), /모든 권리 보유/);
  assert.equal(getUiText('zh-CN', 'nav.home'), '首页');
});

test('brand naming localizes outside Chinese while preserving the traditional Chinese name', () => {
  assert.equal(getBrandIdentity('zh-CN').name, '观隅');
  assert.equal(getBrandIdentity('zh-TW').name, '觀隅');
  assert.equal(getBrandIdentity('en-US').name, 'NewsLens');
  assert.equal(getBrandIdentity('ja-JP').name, 'ニュースの死角');
  assert.equal(getBrandIdentity('ko-KR').name, '뉴스의 사각');
  assert.equal(getBrandIdentity('de-DE').name, 'Nachrichtenwinkel');
  assert.equal(getBrandIdentity('it-IT').name, 'Angolo Notizie');
});

test('manual payment labels cover Creem, Alipay and historical PayPal', () => {
  assert.equal(isSupportedPaymentMethod('alipay_qr'), true);
  assert.equal(isSupportedPaymentMethod('creem'), true);
  assert.equal(isSupportedPaymentMethod('paypal_qr'), true);
  assert.equal(isSupportedPaymentMethod('bank_transfer'), false);
  assert.equal(getPaymentMethodLabel('paypal_qr', 'zh-CN'), 'PayPal 收款码');
  assert.equal(getPaymentMethodLabel('alipay_qr', 'en-US'), 'Alipay QR code');
  assert.equal(getPaymentMethodLabel('creem', 'en-US'), 'Creem');
});

test('Creem receipt references preserve provider IDs and case', () => {
  assert.equal(normalizePaymentReference('creem', ' ord_AbCd1234 '), 'ord_AbCd1234');
  assert.equal(normalizePaymentReference('creem', 'R4H29-0012'), 'R4H29-0012');
  assert.equal(normalizePaymentReference('creem', 'https://creem.io'), null);
  assert.equal(normalizePaymentReference('paypal_qr', '6f3a97de-3c2a'), '6F3A97DE-3C2A');
  assert.equal(normalizePaymentReference('alipay_qr', 'ord_AbCd1234'), null);
});

test('pending payment notifications identify manual payment channels', () => {
  const alipayDetails = Object.fromEntries(buildPendingPaymentDetails({
    orderId: 'order_alipay',
    packageName: '30 点套餐',
    amountCents: 600,
    points: 30,
    paymentMethod: 'alipay_qr',
    paymentNote: '支付宝昵称 zyk',
  }));
  const paypalDetails = Object.fromEntries(buildPendingPaymentDetails({
    orderId: 'order_paypal',
    packageName: '买断套餐',
    amountCents: 3000,
    currency: 'USD',
    points: 0,
    paymentMethod: 'paypal_qr',
    paymentNote: 'PayPal transfer 10:30',
  }));

  assert.equal(alipayDetails['付款方式'], '支付宝收款码');
  assert.equal(paypalDetails['付款方式'], 'PayPal 收款码');
  assert.equal(paypalDetails['付款备注'], 'PayPal transfer 10:30');
  assert.equal(paypalDetails['金额'], '$30.00 USD');
  assert.equal(paypalDetails['点数'], 0);
  const creemDetails = Object.fromEntries(buildPendingPaymentDetails({
    orderId: 'order_creem',
    packageName: '专业点数包',
    amountCents: 899,
    currency: 'USD',
    points: 80,
    paymentMethod: 'creem',
    paymentNote: 'ord_AbCd1234',
  }));
  assert.equal(creemDetails['付款方式'], 'Creem');
});

test('English report guard rejects Chinese prose while allowing fixed enum values', () => {
  const guard = buildReportLanguageSystemGuard('en-US');
  assert.match(guard, /All reader-facing JSON string values must be English/);
  assert.equal(hasUnexpectedChineseReportProse({
    readingValue: '深度阅读',
    speculationRisk: '中',
    newsSummary: 'The report is written in English.',
  }), false);
  assert.equal(hasUnexpectedChineseReportProse({ newsSummary: '这段报告不应出现在英文输出中。' }), true);
});

test('all non-Chinese report languages have a strict target-language guard', () => {
  assert.match(buildReportLanguageSystemGuard('de-DE'), /German/);
  assert.match(buildReportLanguageSystemGuard('ja-JP'), /Japanese/);
  assert.match(buildReportLanguageSystemGuard('ko-KR'), /Korean/);
  assert.equal(hasUnexpectedReportProse({ newsSummary: '这段中文不应出现在德语报告中。' }, 'de-DE'), true);
  assert.equal(hasUnexpectedReportProse({ newsSummary: 'Dies ist ein deutscher Bericht.' }, 'de-DE'), false);
  assert.match(getLanguageRepairErrorMessage('it-IT'), /italiano/i);
});

test('Chinese reading labels group two characters per vertical row', () => {
  assert.deepEqual(getReadWorthAnimationTokens('深度阅读', 'zh-CN'), ['深度', '阅读']);
  assert.deepEqual(getReadWorthAnimationTokens('概览阅读', 'zh-CN'), ['概览', '阅读']);
  assert.deepEqual(getReadWorthAnimationTokens('有限参考', 'zh-CN'), ['有限', '参考']);
  assert.deepEqual(getReadWorthAnimationTokens('材料不足', 'zh-CN'), ['材料', '不足']);
});

test('email delivery prefers SMTP but falls back to DirectMail and never marks no provider as delivered', () => {
  assert.deepEqual(getEmailProviderPlan({ smtpConfigured: true, aliyunConfigured: true }), ['smtp', 'aliyun']);
  assert.deepEqual(getEmailProviderPlan({ smtpConfigured: false, aliyunConfigured: true }), ['aliyun']);
  assert.deepEqual(getEmailProviderPlan({ smtpConfigured: false, aliyunConfigured: false }), []);
});

test('download filenames prioritize the original headline and encode native titles safely', () => {
  assert.equal(reportFilename('新闻：完整标题', 'pdf'), '新闻：完整标题.pdf');
  assert.equal(reportFilename('A/B? C', 'docx'), 'A B C.docx');
  assert.equal(reportFilename('CON', 'md'), '_CON.md');
  assert.ok(Buffer.byteLength(reportFilename('界'.repeat(120) + '🚀', 'md')) <= 203);
  assert.equal(encodedFilename("It's news.md"), 'It%27s%20news.md');
});

test('mail receipts keep actionable authentication codes without storing raw SMTP text', () => {
  const error = { responseCode: 550, response: '550-5.7.26 User example@gmail.com is not authenticated' };
  assert.deepEqual(smtpDeliveryFailure(error), { status: 'failed', detail: 'SMTP 550 5.7.26' });
  assert.equal(smtpDeliveryFailure({ code: 'ETIMEDOUT', command: 'DATA' }).status, 'unknown');
  assert.deepEqual(directMailReceipt({ RequestId: 'fixture-1', EnvId: 42, Code: 'Throttling' }),
    { requestId: 'fixture-1', messageId: '42', code: 'Throttling' });
});

test('registration captcha uses a longer non-ambiguous visual code', () => {
  const value = createCaptchaText(() => 0.4);
  assert.equal(value.length, 6);
  assert.equal(isCaptchaTextSafe(value), true);
  assert.equal(isCaptchaTextSafe('O0I1L'), false);
});

test('AI completion produces one news headline and continuous attributed prose', () => {
  const prompt = buildAiCompletionPrompt({
    title: 'Example report', source: 'Example source', originalContent: 'Original news body.', reportLanguage: 'en-US',
    report: { onlineVerification: { verifiedSources: [{ title: 'Verified source' }] }, keyFindings: [{ title: 'Key finding' }] },
  });
  assert.match(prompt.system, /inverted-pyramid/i);
  assert.match(prompt.system, /Attribute claims/i);
  assert.match(prompt.user, /Verified source/);
  const article = {
    title: 'Library extends weekend opening',
    paragraphs: [
      'The city library will stay open later on weekends from June, according to an announcement by its director.',
      'The city said it would review attendance after three months. It has not announced a budget for the trial.',
    ],
  };
  const markdown = completionArticleMarkdown(JSON.stringify(article));
  assert.equal(markdown, ['# ' + article.title, ...article.paragraphs].join('\n\n'));
  assert.deepEqual(readCompletionArticle(markdown), article);
  assert.equal(completionArticleMarkdown(JSON.stringify({ ...article, paragraphs: [...article.paragraphs, '## Verification notes'] })), null);
  assert.equal(readCompletionArticle('# Headline\n\n## Internal score'), null);
});

test('payment catalogue fixes server-side Starter and Pro prices and benefits', () => {
  assert.deepEqual(getPaymentPackageDefinition('STARTER', 'alipay_qr'), {
    productId: 'STARTER',
    packageType: 'starter_credits',
    packageName: '基础点数包',
    amountCents: 2490,
    currency: 'CNY',
    points: 30,
    proAccessDays: 0,
  });
  assert.deepEqual(getPaymentPackageDefinition('STARTER', 'creem'), {
    productId: 'STARTER',
    packageType: 'starter_credits',
    packageName: '基础点数包',
    amountCents: 399,
    currency: 'USD',
    points: 30,
    proAccessDays: 0,
  });
  assert.deepEqual(getPaymentPackageDefinition('PRO', 'creem'), {
    productId: 'PRO',
    packageType: 'pro_credits',
    packageName: '专业点数包',
    amountCents: 899,
    currency: 'USD',
    points: 80,
    proAccessDays: 30,
  });
});

test('Pro access starts immediately and renewals extend from the active expiry', () => {
  const now = new Date('2026-07-19T00:00:00.000Z');
  assert.equal(calculateProAccessExpiry(now, null, 30).toISOString(), '2026-08-18T00:00:00.000Z');
  assert.equal(
    calculateProAccessExpiry(now, new Date('2026-08-01T00:00:00.000Z'), 30).toISOString(),
    '2026-08-31T00:00:00.000Z'
  );
  assert.equal(
    calculateProAccessExpiry(now, new Date('2026-10-10T00:00:00.000Z'), 30).toISOString(),
    '2026-11-09T00:00:00.000Z'
  );
});

test('administrator recipients merge configured and database super-admin emails', () => {
  assert.deepEqual(
    mergeAdminRecipientEmails(['ops@example.com, root@example.com', 'root@example.com'], ['owner@example.com', 'OPS@example.com']),
    ['ops@example.com', 'root@example.com', 'owner@example.com']
  );
});

test('analysis timeout is configurable but remains within the background job budget', () => {
  assert.equal(getAnalysisTimeoutMs(undefined), 255_000);
  assert.equal(getAnalysisTimeoutMs('120000'), 120_000);
  assert.equal(getAnalysisTimeoutMs('999999'), 270_000);
  assert.equal(getAnalysisTimeoutMs('invalid'), 255_000);
});

test('thinking depth changes model output budget and explicit non-chain-of-thought instruction', () => {
  assert.equal(getModelOutputTokenBudget('none'), 8_000);
  assert.equal(getModelOutputTokenBudget('medium'), 14_000);
  assert.equal(getModelOutputTokenBudget('extreme'), 24_000);
  assert.match(getReasoningDepthInstruction('high', 'en-US'), /cross-check/i);
  assert.match(getReasoningDepthInstruction('extreme', 'zh-CN'), /不得输出隐藏推理过程/);
});

test('web source cleanup removes only model-selected exact source material', () => {
  const source = [
    'Breaking News',
    'The first article paragraph contains confirmed details and context.',
    'Subscribe now to continue reading',
    'The second article paragraph quotes the main participant and gives more evidence.',
    'Related stories: another headline',
  ].join('\n');

  assert.match(numberSourceLines(source), /^\[L1\] Breaking News/m);
  assert.match(numberSourceLines(source), /^\[L4\] The second article paragraph/m);

  const result = applyModelSourceCleanup(source, {
    applied: true,
    removeLineNumbers: [3, 5],
    removeExactFragments: ['Breaking News'],
  }, true);

  assert.equal(result.applied, true);
  assert.equal(result.removedLineCount, 2);
  assert.equal(result.removedFragmentCount, 1);
  assert.doesNotMatch(result.content, /Subscribe now|Related stories|Breaking News/);
  assert.match(result.content, /first article paragraph/);
  assert.match(result.content, /second article paragraph/);
});

test('web source cleanup rejects destructive removal and never cleans manual input', () => {
  const source = [
    'This is the first substantial paragraph of the article with important facts.',
    'This is the second substantial paragraph of the article with more context.',
    'This is the final substantial paragraph and conclusion of the article.',
  ].join('\n');

  const destructive = applyModelSourceCleanup(source, {
    applied: true,
    removeLineNumbers: [1, 2, 3],
    removeExactFragments: [],
  }, true);
  assert.equal(destructive.applied, false);
  assert.equal(destructive.content, source);

  const manual = applyModelSourceCleanup(source, {
    applied: true,
    removeLineNumbers: [1],
    removeExactFragments: [],
  }, false);
  assert.equal(manual.applied, false);
  assert.equal(manual.content, source);
});

test('formal export chrome is localized for every enabled report language', () => {
  for (const language of EXPORT_LANGUAGES) {
    assert.ok(exportCopy(language, '新闻叙事审视报告', 'News Narrative Review Report'));
    assert.ok(exportCopy(language, '验证路线图', 'Verification roadmap'));
    assert.ok(exportFieldLabel(language, 'verificationStatus', 'Verification status'));
    assert.ok(exportLocalizedValue(language, 'pending_verification'));
    assert.ok(getExportBrand(language).name);
  }
  assert.equal(exportCopy('ja-JP', '新闻叙事审视报告', 'News Narrative Review Report'), 'ニュース叙事検証レポート');
  assert.equal(exportLocalizedValue('ko-KR', 'pending_verification'), '검증 필요');
  assert.equal(exportLocalizedValue('en-US', '深度阅读'), 'In-depth Reading');
  assert.equal(exportLocalizedValue('zh-TW', '有限参考'), '有限參考');
  assert.equal(exportLocalizedValue('ja-JP', '概览阅读'), '概要把握');
  assert.equal(exportLocalizedValue('ko-KR', '有限参考'), '제한적 참고');
  assert.equal(exportLocalizedValue('de-DE', '材料不足'), 'Unzureichende Grundlage');
  assert.equal(exportLocalizedValue('it-IT', '概览阅读'), 'Lettura d’insieme');
  assert.equal(exportFieldLabel('de-DE', 'evidenceGrade', 'Evidence grade'), 'Belegstufe');
  assert.equal(getExportBrand('it-IT').name, 'Angolo Notizie');
});

test('completion email contains a structured full report in the selected language', () => {
  const chinese = buildReportCompletionEmail({
    reportUrl: 'https://example.com/audits/a1',
    audit: {
      id: 'a1', title: '示例新闻', source: '示例来源', reportLanguage: 'zh-CN',
      modelName: 'test-model', reasoningDepth: 'high', createdAt: '2026-07-12T00:00:00.000Z',
    },
    report: {
      newsSummary: '这是一段新闻摘要。',
      oneSentenceConclusion: '应核验关键数据。',
      readingValue: '概览阅读',
      readingValueReason: '信息尚不完整。',
      scores: { credibility: 60, informationCompleteness: 45, narrativeBias: 68, evidenceStrength: 50, speculationRisk: 63 },
      keyFindings: [{ title: '关键发现', content: '发现说明', evidenceGrade: 'C', verificationStatus: 'source_supported', speculationRisk: '低', nextVerification: '查阅原始数据' }],
      questionsToAsk: ['关键数据来自哪里？'],
      riskNotice: '结论受原文信息范围限制。',
    },
  });
  assert.match(chinese.subject, /观隅分析已完成/);
  assert.match(chinese.html, /新闻简要总结/);
  assert.match(chinese.html, /关键发现/);
  assert.match(chinese.text, /关键数据来自哪里/);

  const english = buildReportCompletionEmail({
    reportUrl: 'https://example.com/audits/a2',
    audit: { id: 'a2', title: 'Example news', source: 'Example source', reportLanguage: 'en-US', createdAt: '2026-07-12T00:00:00.000Z' },
    report: { newsSummary: 'An English summary.', oneSentenceConclusion: 'Check the source data.' },
  });
  assert.match(english.subject, /analysis complete/i);
  assert.match(english.html, /News summary/);
  assert.doesNotMatch(english.html, /新闻简要总结/);
});

test('transactional emails keep the same details in plain text and HTML and escape dynamic content', () => {
  const email = buildTransactionalEmail({
    subject: '通知 <草稿>',
    paragraphs: ['第一行\n第二行 & 内容'],
    details: [['付款备注', '<img src=x>\n第二行'], ['点数', 0]],
    action: { label: '查看订单', url: 'https://example.com/account?a=1&b=2' },
  });
  assert.match(email.text, /付款备注：<img src=x>\n第二行/);
  assert.match(email.text, /点数：0/);
  assert.match(email.html, /通知 &lt;草稿&gt;/);
  assert.match(email.html, /第一行<br>第二行 &amp; 内容/);
  assert.match(email.html, /&lt;img src=x&gt;<br>第二行/);
  assert.match(email.html, /href="https:\/\/example\.com\/account\?a=1&amp;b=2"/);
  assert.doesNotMatch(email.html, /<img/);
});

test('verification and report ready emails put their primary task in both email formats', () => {
  const verification = buildVerificationEmail({ subject: '观隅注册验证码', code: '052384' });
  assert.equal(verification.subject, '观隅注册验证码');
  assert.match(verification.html, /<h1[^>]*>注册验证码<\/h1>/);
  for (const body of [verification.text, verification.html]) {
    assert.match(body, /052384/);
    assert.match(body, /10 分钟/);
  }

  const reportUrl = 'https://example.com/audits/private-report';
  const chinese = buildReportReadyEmail({ reportUrl, language: 'zh-CN' });
  const english = buildReportReadyEmail({ reportUrl, language: 'en-US' });
  assert.match(chinese.html, /查看报告/);
  assert.match(english.html, /View report/);
  for (const email of [chinese, english]) {
    assert.match(email.html, /href="https:\/\/example\.com\/audits\/private-report"/);
    assert.ok(email.text.includes(reportUrl));
  }
});

test('English report chrome translates fixed Chinese schema enums and metadata labels', () => {
  assert.equal(getReportText('meta', 'en-US'), '17. Report metadata');
  assert.equal(formatJudgmentType('基于原文的合理推断', 'en-US'), 'Reasonable inference from the article');
  assert.equal(formatEvidenceGrade('D', 'en-US'), 'Evidence D');
  assert.equal(formatVerificationStatus('pending_verification', 'en-US'), 'Needs verification');
  assert.equal(formatSpeculationRisk('中', 'en-US'), 'Uncertainty: medium');
  assert.equal(formatMaterialType('多源报道', 'en-US'), 'Multiple-source reporting');
  assert.equal(formatPriority('高', 'en-US'), 'Priority: high');
});

test('report chrome localizes evidence labels for every newly supported locale', () => {
  assert.equal(getReportText('meta', 'zh-TW'), '17. 報告資訊');
  assert.equal(getReportText('meta', 'ja-JP'), '17. レポート情報');
  assert.equal(getReportText('meta', 'ko-KR'), '17. 보고서 정보');
  assert.equal(getReportText('meta', 'de-DE'), '17. Berichtsdaten');
  assert.equal(getReportText('meta', 'it-IT'), '17. Metadati del rapporto');
  assert.equal(formatEvidenceGrade('C', 'ja-JP'), '根拠 C');
  assert.equal(formatVerificationStatus('pending_verification', 'ko-KR'), '검증 필요');
  assert.equal(formatJudgmentType('待外部验证的假设', 'de-DE'), 'Hypothese mit externem Pruefbedarf');
  assert.equal(formatPriority('高', 'it-IT'), 'Priorita: alta');
});

test('unconfirmed verification entries are rendered as reader-facing text, never object coercion', () => {
  assert.equal(
    formatUnconfirmedItem({ title: 'Evacuation figures', reason: 'No independent source was provided.' }),
    'Evacuation figures: No independent source was provided.'
  );
  assert.equal(formatUnconfirmedItem({ claim: 'Death toll', note: 'No primary document found.' }), 'Death toll: No primary document found.');
  assert.equal(formatUnconfirmedItem({ unexpected: true }), '');
});

test('English reading-value animation keeps whole words together', () => {
  assert.deepEqual(getReadWorthAnimationTokens('Overview Reading', 'en-US'), ['Overview', 'Reading']);
  assert.deepEqual(getReadWorthAnimationTokens('Limited Reference', 'en-US'), ['Limited', 'Reference']);
  assert.deepEqual(getReadWorthAnimationTokens('概览阅读', 'zh-CN'), ['概览', '阅读']);
});

test('Guanyu Card uses a dedicated five-field prompt and recovers JSON wrapped with model prose', () => {
  const prompt = buildGuanyuCardPrompt({
    title: 'Example article',
    source: 'Example News',
    reportLanguage: 'en-US',
    report: {
      oneSentenceConclusion: 'The article gives a useful event account but leaves its source data unclear.',
      readingValue: '概览阅读',
      keyFindings: [{ title: 'Source gap', content: 'The evacuation figure is attributed to one source.' }],
      questionsToAsk: ['Which primary record supports the evacuation figure?'],
    },
  });

  assert.match(prompt.system, /exactly these five keys/i);
  assert.match(prompt.system, /oneSentenceView/);
  assert.doesNotMatch(prompt.system, /Nine-Lens/i);
  assert.match(prompt.user, /Example article/);

  assert.deepEqual(
    parseGuanyuCardContent(JSON.stringify({
      oneSentenceView: 'Check the source trail behind the headline figure.',
      mostCredible: 'The article directly documents the event location.',
      largestInformationGap: 'The evacuation total has no linked primary record.',
      mostWorthAsking: 'Which agency published the underlying evacuation count?',
      readingValue: '概览阅读',
    }), 'en-US'),
    {
      oneSentenceView: 'Check the source trail behind the headline figure.',
      mostCredible: 'The article directly documents the event location.',
      largestInformationGap: 'The evacuation total has no linked primary record.',
      mostWorthAsking: 'Which agency published the underlying evacuation count?',
      readingValue: '概览阅读',
    }
  );

  assert.deepEqual(parseGuanyuCardContent(JSON.stringify({
    oneSentenceView: 'A view',
    mostCredible: 'A fact',
    largestInformationGap: 'A gap',
    mostWorthAsking: 'A question?',
    readingValue: '概览阅读',
    extraField: 'not allowed',
  }), 'en-US'), {
    oneSentenceView: 'A view',
    mostCredible: 'A fact',
    largestInformationGap: 'A gap',
    mostWorthAsking: 'A question?',
    readingValue: '概览阅读',
  });

  assert.equal(
    parseGuanyuCardContent(`Here is the card:\n\n${JSON.stringify({
      oneSentenceView: 'A view',
      mostCredible: 'A fact',
      largestInformationGap: 'A gap',
      mostWorthAsking: 'A question?',
      readingValue: 'Skimmable',
    })}`, 'en-US').readingValue,
    '概览阅读'
  );
  assert.equal(parseGuanyuCardContent(JSON.stringify({
    oneSentenceView: '要点',
    mostCredible: '根拠',
    largestInformationGap: '不足',
    mostWorthAsking: '質問',
    readingValue: '概要把握',
  }), 'ja-JP').readingValue, '概览阅读');

  const longCard = parseGuanyuCardContent(JSON.stringify({
    oneSentenceView: 'a'.repeat(166),
    mostCredible: 'A fact',
    largestInformationGap: 'A gap',
    mostWorthAsking: 'A question?',
    readingValue: '概览阅读',
  }), 'en-US');
  assert.equal(longCard.oneSentenceView.length, 166);
});

test('Guanyu Card fallback remains shareable from persisted report fields', () => {
  assert.deepEqual(buildGuanyuCardFallback({
    reportLanguage: 'zh-CN',
    report: {
      oneSentenceConclusion: '原文给出了事件经过，但关键统计口径仍需核对。',
      readingValue: '概览阅读',
      quickSignals: {
        mostCredibleInfo: '事件地点与时间有原文明确表述。',
        biggestGap: '原文没有附上统计口径。',
      },
      questionsToAsk: ['统计数字对应的原始记录是什么？'],
    },
  }), {
    oneSentenceView: '原文给出了事件经过，但关键统计口径仍需核对。',
    mostCredible: '事件地点与时间有原文明确表述。',
    largestInformationGap: '原文没有附上统计口径。',
    mostWorthAsking: '统计数字对应的原始记录是什么？',
    readingValue: '概览阅读',
  });
});

test('manual verification recalculates scores from the immutable report baseline', () => {
  const report = {
    meta: { reportLanguage: 'zh-CN' },
    scores: {
      credibility: 60,
      informationCompleteness: 50,
      narrativeBias: 55,
      evidenceStrength: 45,
      speculationRisk: 60,
    },
    readingValue: '概览阅读',
    readingUtility: {
      publicImportance: 60,
      informationGain: 58,
      uniqueness: 50,
      explanatoryDepth: 55,
      actionability: 52,
      informationDensity: 62,
    },
    readingValueReason: '原始理由：报道提供了基本背景和后续核验线索。',
    verificationRoadmap: [
      { question: '核对机场运行记录', materialType: '数据', whyItMatters: '用于确认事件是否发生', priority: '高' },
      { question: '核对官方声明', materialType: '当事方回应', whyItMatters: '用于比较各方说法', priority: '中' },
    ],
    evidenceVerificationSummary: { pendingVerificationClaims: [], unableToVerifyClaims: [] },
  };

  const first = applyManualVerification(report, { index: 0, outcome: 'verified', updatedAt: '2026-07-14T00:00:00.000Z' });
  assert.deepEqual(first.scores, {
    credibility: 61,
    informationCompleteness: 52,
    narrativeBias: 55,
    evidenceStrength: 48,
    speculationRisk: 57,
  });
  assert.equal(first.report.manualVerifications.length, 1);
  assert.equal(first.readingValue, '概览阅读');
  assert.equal(first.report.readingValueReason, '原始理由：报道提供了基本背景和后续核验线索。');
  assert.match(first.report.readingValueVerificationReason, /已找到可核验材料/);
  assert.match(first.report.evidenceVerificationSummary.pendingVerificationClaims[0], /已找到可核验材料/);

  const changed = applyManualVerification(first.report, { index: 0, outcome: 'unverified', updatedAt: '2026-07-14T00:01:00.000Z' });
  assert.deepEqual(changed.scores, {
    credibility: 59,
    informationCompleteness: 48,
    narrativeBias: 56,
    evidenceStrength: 43,
    speculationRisk: 63,
  });
  assert.equal(changed.report.manualVerifications.length, 1);
  assert.equal(changed.readingValue, '概览阅读');
  assert.equal(changed.report.readingValueReason, '原始理由：报道提供了基本背景和后续核验线索。');
  assert.match(changed.report.readingValueVerificationReason, /暂未找到可核验材料/);
  assert.match(changed.report.evidenceVerificationSummary.unableToVerifyClaims[0], /暂未找到可核验材料/);
});

test('recommended RSS balances in-depth feeds with existing coverage and retains manual choices', () => {
  const deep = ['dialogue-earth', 'the-conversation', 'carbon-brief'];
  assert.deepEqual(DEFAULT_RSS_FEED_IDS, [...deep, 'dw-news', 'the-guardian', 'people-daily']);
  assert.ok(RSS_SOURCE_CATALOG.every(source => source.feedUrl.startsWith('https://')));
  for (const id of deep) {
    assert.equal(RSS_SOURCE_CATALOG.find(source => source.id === id)?.headlineOnly, true);
  }
  const explicit = { catalogIds: ['npr-news', 'new-york-times', 'china-news-service', 'rthk-news'], customFeeds: [] };
  assert.deepEqual(getEffectiveRssSourceConfig({ canUseOwnApi: false, adminConfig: explicit }), explicit);
  assert.deepEqual(getEffectiveRssSourceConfig({ canUseOwnApi: false, adminConfig: '[]' }).catalogIds, DEFAULT_RSS_FEED_IDS);
});

test('headline-only RSS omits supplied descriptions, article HTML and media', () => {
  const source = RSS_SOURCE_CATALOG.find(source => source.id === 'dialogue-earth');
  const [entry] = parseRssXml(`<rss><channel><item>
    <title>Test headline</title><link>https://dialogue.earth/zh/sample</link><pubDate>Wed, 25 Nov 2026 03:00:00 GMT</pubDate>
    <description>Publisher excerpt</description><content:encoded>Publisher body</content:encoded>
    <media:content url="https://dialogue.earth/photo.jpg" medium="image" width="800" />
  </item></channel></rss>`, source);
  assert.deepEqual(entry, {
    id: 'dialogue-earth:https://dialogue.earth/zh/sample', sourceId: 'dialogue-earth', sourceName: 'Dialogue Earth',
    title: 'Test headline', url: 'https://dialogue.earth/zh/sample', publishedAt: '2026-11-25T03:00:00.000Z',
  });
});

test('RSS parser normalizes RSS, RDF and Atom headlines with bounded excerpts, without an analysis body', () => {
  const rss = parseRssXml(`<?xml version="1.0"?><rss><channel><item><title>First headline</title><link>https://example.com/one</link><pubDate>Sun, 13 Jul 2026 08:00:00 GMT</pubDate><description>Do not expose full content.</description></item></channel></rss>`, {
    id: 'example',
    name: 'Example',
    feedUrl: 'https://example.com/feed.xml',
  });
  const rdf = parseRssXml(`<?xml version="1.0"?><rdf:RDF><item><title>Second headline</title><link>https://example.com/two</link><date>2026-07-13T09:00:00Z</date></item></rdf:RDF>`, {
    id: 'example',
    name: 'Example',
    feedUrl: 'https://example.com/feed.xml',
  });
  const atom = parseRssXml(`<?xml version="1.0"?><feed><entry><title>Third headline</title><link href="https://example.com/three"/><updated>2026-07-13T10:00:00Z</updated><content>Not returned</content></entry></feed>`, {
    id: 'example',
    name: 'Example',
    feedUrl: 'https://example.com/feed.xml',
  });

  assert.deepEqual(rss, [{ id: 'example:https://example.com/one', sourceId: 'example', sourceName: 'Example', title: 'First headline', url: 'https://example.com/one', publishedAt: '2026-07-13T08:00:00.000Z', summary: 'Do not expose full content.' }]);
  assert.deepEqual(rdf, [{ id: 'example:https://example.com/two', sourceId: 'example', sourceName: 'Example', title: 'Second headline', url: 'https://example.com/two', publishedAt: '2026-07-13T09:00:00.000Z' }]);
  assert.deepEqual(atom, [{ id: 'example:https://example.com/three', sourceId: 'example', sourceName: 'Example', title: 'Third headline', url: 'https://example.com/three', publishedAt: '2026-07-13T10:00:00.000Z', summary: 'Not returned' }]);
});

test('RSS parser disables entity expansion and tolerates malformed XML', () => {
  const malicious = parseRssXml(`<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><rss><channel><item><title>&xxe;</title><link>https://example.com/one</link></item></channel></rss>`, {
    id: 'example',
    name: 'Example',
    feedUrl: 'https://example.com/feed.xml',
  });
  assert.ok(Array.isArray(malicious));
  const title = String(malicious[0]?.title || '');
  assert.equal(title.includes('/etc/passwd'), false);
  assert.deepEqual(parseRssXml('<rss><channel><item>', {
    id: 'example',
    name: 'Example',
    feedUrl: 'https://example.com/feed.xml',
  }), []);
});

test('People Daily official headline source extracts current homepage titles instead of stale legacy RSS items', () => {
  const headlines = parseRssXml(`
    <html><body>
      <h1 id="rm_topline"><a href="http://edu.people.com.cn/n1/2026/0712/c1006-40758608.html">首页头条</a></h1>
      <div class="news-content"><a href="http://world.people.com.cn/n1/2026/0712/c1002-40758903.html">即时新闻</a></div>
      <ul class="blist1"><li><a href="http://politics.people.com.cn/n1/2026/0712/c1001-40758887.html">要闻播报</a></li></ul>
    </body></html>
  `, {
    id: 'people-daily',
    name: "People's Daily",
    feedUrl: 'https://www.people.com.cn/',
    feedFormat: 'html',
  });

  assert.deepEqual(headlines, [
    { id: 'people-daily:http://edu.people.com.cn/n1/2026/0712/c1006-40758608.html', sourceId: 'people-daily', sourceName: "People's Daily", title: '首页头条', url: 'http://edu.people.com.cn/n1/2026/0712/c1006-40758608.html', publishedAt: '2026-07-12T00:00:00.000Z' },
    { id: 'people-daily:http://world.people.com.cn/n1/2026/0712/c1002-40758903.html', sourceId: 'people-daily', sourceName: "People's Daily", title: '即时新闻', url: 'http://world.people.com.cn/n1/2026/0712/c1002-40758903.html', publishedAt: '2026-07-12T00:00:00.000Z' },
    { id: 'people-daily:http://politics.people.com.cn/n1/2026/0712/c1001-40758887.html', sourceId: 'people-daily', sourceName: "People's Daily", title: '要闻播报', url: 'http://politics.people.com.cn/n1/2026/0712/c1001-40758887.html', publishedAt: '2026-07-12T00:00:00.000Z' },
  ]);
});

test('RSS source config keeps catalog preferences and rejects unsafe custom feed URLs', () => {
  assert.deepEqual(
    normalizeRssSourceConfig({ catalogIds: ['bbc-news', 'unknown', 'bbc-news'], customFeeds: [] }),
    { catalogIds: ['bbc-news'], customFeeds: [] }
  );
  assert.equal(validateCustomRssUrl('https://feeds.example.org/news.xml'), 'https://feeds.example.org/news.xml');
  assert.equal(validateCustomRssUrl('http://127.0.0.1:8080/rss.xml'), '');
  assert.equal(validateCustomRssUrl('file:///etc/passwd'), '');
  assert.equal(validateCustomRssUrl('https://user:pass@example.com/feed.xml'), '');
  assert.deepEqual(
    normalizeRssSourceConfig({ catalogIds: ['south-china-morning-post', 'initium-media'], customFeeds: [] }).catalogIds,
    ['people-daily', 'rthk-news']
  );
});

test('RSS uses admin defaults until an eligible user saves a personal source configuration', () => {
  const admin = { catalogIds: ['bbc-news', 'people-daily'], customFeeds: [] };
  const personal = { catalogIds: ['dw-news'], customFeeds: [{ name: 'My feed', url: 'https://example.org/rss.xml' }] };

  assert.deepEqual(getEffectiveRssSourceConfig({ canUseOwnApi: false, adminConfig: admin, personalConfig: personal }), admin);
  assert.deepEqual(getEffectiveRssSourceConfig({ canUseOwnApi: true, adminConfig: admin, personalConfig: personal }), personal);
  assert.deepEqual(getEffectiveRssSourceConfig({ canUseOwnApi: true, adminConfig: admin, personalConfig: { catalogIds: [], customFeeds: [] } }), admin);
});

test('new billing, export and discussion copy is localized for every enabled UI locale', () => {
  for (const locale of UI_LANGUAGE_OPTIONS.map((option) => option.value)) {
    for (const key of ['billing.starter', 'billing.pro', 'billing.analysisRule', 'export.pdf', 'discussion.title', 'discussion.post', 'discussion.report', 'discussion.moderation', 'discussion.loadMore', 'discussion.loadingMore', 'order.creatingTitle', 'order.syncingDetail', 'order.createdTitle', 'order.createFailed']) {
      const value = getUiText(locale, key, '');
      assert.notEqual(value, '', `${locale} should translate ${key}`);
      assert.notEqual(value, key, `${locale} should not expose ${key}`);
    }
  }
});
