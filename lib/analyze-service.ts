import { createHash } from 'node:crypto';
import { isNewsPushRef } from '@/lib/home-news-types';
import type { Prisma } from '@/lib/generated/prisma/client';
import { after, NextResponse } from 'next/server';
import { cacheDelByPrefix, CACHE_KEYS } from '@/lib/cache';
import { prisma } from '@/lib/prisma';
import { buildCompactFallbackPrompt, buildPrompt } from '@/lib/prompts';
import { buildReportLanguageJsonRepairPrompt, buildReportLanguageSystemGuard, getLanguageRepairErrorMessage, hasUnexpectedReportProse } from '@/lib/report-language-core.mjs';
import { computeReadWorth } from '@/lib/readWorth';
import { personalDeepseekSearchOptions, platformDeepseekSearchOptions } from '@/lib/search-config';
import { searchWeb, WebSearchOptions } from '@/lib/search';
import { WebResearchSession } from '@/lib/web-research';
import { paidSearchAllowed, customWebResearchEnabled, effectiveSearchMode } from '@/lib/web-search-policy';
import { decryptSecret } from '@/lib/secret';
import { chooseModelConfig, personalModelFingerprint } from '@/lib/model-config';
import { ensureRuntimeSchema } from '@/lib/db-bootstrap';
import { buildUsagePlan, commitUsageWithResult, getOrCreateAppSetting, refundAnalysisUsage, reserveAnalysisUsage } from '@/lib/billing';
import { normalizeReportTone } from '@/lib/report-tone';
import { normalizeReportLanguage } from '@/lib/types';
import { getAnalysisTimeoutMs, getModelOutputTokenBudget, normalizeThinkingDepthCore } from '@/lib/reasoning-depth-core.mjs';
import { formatUnconfirmedItem } from '@/lib/report-display-core.mjs';
import { applyModelSourceCleanup } from '@/lib/source-content-cleanup.mjs';
import { operationCostCents } from '@/lib/platform-model-core.mjs';
import { decodePlatformModelSnapshot, platformModelSnapshot, resolvePlatformModel, resolvePlatformModelApiKey, type PlatformModelSnapshot } from '@/lib/platform-models';
import { invokeModel, type ModelInvocationResult, type RuntimeUsage } from '@/lib/model-runtime';
import { recordModelUsage } from '@/lib/model-usage';
import { normalizeEvidenceReferences } from '@/lib/report-evidence';
import { normalizeReportTimeline } from '@/lib/report-timeline';
import { normalizeReaderArticle } from '@/lib/report-reading';
import { normalizeEmphasisPhrases } from '@/lib/report-emphasis';
import type { UsagePlan, UsageSource } from '@/lib/billing';
import type {
  AnalysisMode,
  AnalysisResult,
  EvidenceGrade,
  PublishedAtConfidence,
  ReportScores,
  SpeculationRisk,
  VerificationStatusCode,
  JudgmentType,
  ReportLanguage,
  ReadingUtilityFactors,
} from '@/lib/types';
import { AppError, toClientError } from '@/lib/app-error';
import { checkAnalysisOutput } from '@/lib/analysis-output';
import { articleFromGuanyuExport, assertArticleText } from '@/lib/article-input';
import { articleSearchKeywords, articleSourceRelevance } from '@/lib/report-source-relevance';

const MAX_NEWS_CONTENT_LENGTH = 30000;
const EMPTY_ONLINE_TITLES = new Set(['相关背景来源', '待核验线索', '来源标题', '未提供', '暂无']);
const EMPTY_ONLINE_TEXT = new Set(['可作为背景核对方向。', '当前无可靠条目。', '未找到可用于外部核验的可靠来源。']);

function asArray<T = any>(value: unknown): T[] {
  return Array.isArray(value) ? value as T[] : [];
}

function cleanTitle(value: unknown, fallback: string) {
  const text = String(value || '').trim();
  if (!text || text === '未提供' || text === '暂无') return fallback;
  return text;
}

function normalizeEvidenceGrade(value: unknown): EvidenceGrade {
  return ['A', 'B', 'C', 'D', 'E'].includes(String(value)) ? String(value) as EvidenceGrade : 'D';
}

function normalizeRisk(value: unknown): SpeculationRisk {
  return value === '高' || value === '低' ? value : '中';
}

export function normalizeVerificationStatus(value: unknown, hasExternalResults: boolean): VerificationStatusCode {
  const raw = String(value || '').trim();
  if (raw === 'externally_verified') return hasExternalResults ? 'externally_verified' : 'source_supported';
  if (raw === 'source_supported' || raw === 'partially_supported' || raw === 'pending_verification' || raw === 'unable_to_verify') return raw;
  if (raw === '已核验') return hasExternalResults ? 'externally_verified' : 'source_supported';
  if (raw === '原文支持') return 'source_supported';
  if (raw === '部分核验' || raw === '部分支持') return 'partially_supported';
  if (raw === '暂无法确认') return 'unable_to_verify';
  return 'pending_verification';
}

function normalizePublishedAt(value: unknown): string {
  const raw = String(value || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const cnMatch = raw.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
  if (cnMatch) {
    const [, year, month, day] = cnMatch;
    return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  }
  return '';
}

function normalizePublishedAtConfidence(value: unknown): PublishedAtConfidence {
  if (value === 'high' || value === 'medium' || value === 'low') return value;
  return 'unknown';
}

function normalizeJudgmentType(value: unknown): JudgmentType {
  if (value === '原文明确事实' || value === '待外部验证的假设') return value;
  return '基于原文的合理推断';
}

function stringArray(value: unknown, fallback: string[] = []) {
  const items = asArray<string>(value)
    .map((item) => String(item || '').trim())
    .filter(Boolean);
  return items.length ? items : fallback;
}

function safeHostname(url: string) {
  try {
    return new URL(url).hostname;
  } catch {
    return '外部来源';
  }
}

function getScores(parsed: any): ReportScores {
  const src = parsed.scores;
  return {
    credibility: src.credibility,
    informationCompleteness: src.informationCompleteness,
    narrativeBias: src.narrativeBias,
    evidenceStrength: src.evidenceStrength,
    speculationRisk: src.speculationRisk,
  };
}

function getReadingUtility(parsed: any): ReadingUtilityFactors {
  const src = parsed.readingUtility;
  return {
    publicImportance: src.publicImportance,
    informationGain: src.informationGain,
    uniqueness: src.uniqueness,
    explanatoryDepth: src.explanatoryDepth,
    actionability: src.actionability,
    informationDensity: src.informationDensity,
  };
}

function normalizeClaimStatus(value: unknown, hasVerifiedReference: boolean): VerificationStatusCode {
  const status = normalizeVerificationStatus(value, true);
  return status === 'externally_verified' && !hasVerifiedReference ? 'pending_verification' : status;
}

function normalizeJudgment(item: any, fallbackTitle: string, hasExternalResults: boolean) {
  return {
    title: cleanTitle(item?.title || item?.claim || item?.expression, fallbackTitle),
    content: String(item?.content || item?.detail || item?.reason || item?.why_it_matters || '当前材料不足，无法形成可靠判断。'),
    judgmentType: normalizeJudgmentType(item?.judgmentType || item?.judgment_type),
    evidenceGrade: normalizeEvidenceGrade(item?.evidenceGrade || item?.evidence_grade || item?.evidence_strength || item?.grade),
    verificationStatus: normalizeClaimStatus(item?.verificationStatus || item?.verification_status, hasExternalResults),
    speculationRisk: normalizeRisk(item?.speculationRisk || item?.speculation_risk),
    nextVerification: String(item?.nextVerification || item?.verification_method || '寻找原始材料、公开数据、多方报道或当事方回应进行核验。'),
  };
}

function normalizeGap(item: any, fallbackTitle: string) {
  return {
    title: cleanTitle(item?.title || item?.missing_information, fallbackTitle),
    description: String(item?.description || item?.detail || item?.missing_information || '原文未披露但影响判断的关键信息。'),
    whyItMatters: String(item?.whyItMatters || item?.why_it_matters || '该信息会影响对报道完整性和因果链条的判断。'),
    currentEvidenceGrade: normalizeEvidenceGrade(item?.currentEvidenceGrade || item?.evidence_grade || item?.evidence_strength),
    verificationStatus: normalizeClaimStatus(item?.verificationStatus || item?.verification_status, false),
    nextVerification: String(item?.nextVerification || item?.verification_method || '寻找原始材料、公开数据、多方报道或当事方回应进行核验。'),
  };
}

export function normalizeSourceUrl(value: unknown) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
    url.hash = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return '';
  }
}

export function normalizeOnlineVerification(parsed: any, factCheckSources: Awaited<ReturnType<typeof searchWeb>>, reportLanguage: ReportLanguage, searchEnabled?: boolean) {
  const existing = parsed?.onlineVerification || parsed?.web_verification || {};
  const observedSources = new Map(factCheckSources.flatMap(source => {
    const url = normalizeSourceUrl(source?.url);
    return url ? [[url, source] as const] : [];
  }));
  const hasExternalResults = observedSources.size > 0;
  const findings = asArray(parsed?.keyFindings || parsed?.key_findings).slice(0, 3);
  const noReliableSourcesMessage = !reportLanguage.startsWith('zh-')
    ? 'No reliable source was found for external verification.'
    : '未找到可用于外部核验的可靠来源。';
  const seen = new Set<string>();
  const sourceFromSearch = (source: any, verified = false) => {
    const url = normalizeSourceUrl(source?.url);
    const observed = observedSources.get(url);
    if (!observed || seen.has(url)) return null;
    const { originalQuote } = normalizeEvidenceReferences({ originalQuote: source.evidenceQuote }, observed.snippet || '', []);
    if (verified) {
      if (!originalQuote || normalizeVerificationStatus(source.verificationStatus || source.verification_status, true) !== 'externally_verified') return null;
      const supportsFinding = findings.some(finding =>
        asArray(finding?.sourceUrls || finding?.source_urls).some(link => normalizeSourceUrl(link) === url)
        && articleSourceRelevance(String(finding?.title || ''), String(finding?.content || finding?.detail || ''))(originalQuote),
      );
      if (!supportsFinding) return null;
    }
    const retrievedAs = observed.provider === 'webpage' ? 'page' as const : 'search' as const;
    const sourcePage = /^#page=([1-9]\d{0,5})$/u.exec(new URL(observed.url).hash)?.[1];
    seen.add(url);
    return {
      title: observed.title?.trim() || safeHostname(url),
      url,
      sourceType: String(source?.sourceType || source?.source_type || observed.provider || '相关来源'),
      relevance: String(source?.relevance || '').trim(),
      verificationStatus: verified ? 'externally_verified' as const : 'pending_verification' as const,
      evidenceGrade: verified ? normalizeEvidenceGrade(source?.evidenceGrade || source?.evidence_grade || 'D') : 'D' as const,
      note: originalQuote || observed.snippet || '',
      retrievedAs,
      sourcePage,
      excerpt: retrievedAs === 'page' && verified ? originalQuote : undefined,
    };
  };

  if (!(searchEnabled ?? (existing?.enabled || hasExternalResults))) {
    return {
      enabled: false,
      status: 'not_enabled' as const,
      verifiedSources: [],
      backgroundSources: [],
      pendingLeads: [],
      unableToConfirm: [],
    };
  }

  const verifiedSources = asArray(existing.verifiedSources || existing.verified_sources)
    .map(source => sourceFromSearch(source, true)).filter(source => source !== null);
  const backgroundSources = asArray(existing.backgroundSources || existing.background_sources)
    .map(source => sourceFromSearch(source)).filter(source => source !== null);
  const pendingLeads = asArray(existing.pendingLeads || existing.leads_to_verify)
    .map(source => sourceFromSearch(source)).filter(source => source !== null);
  const unableToConfirm = asArray<string>(existing.unableToConfirm || existing.unconfirmed_items)
    .map((item) => formatUnconfirmedItem(item))
    .filter((item) => item && !EMPTY_ONLINE_TEXT.has(item) && !EMPTY_ONLINE_TITLES.has(item));
  const hasAnyResult = verifiedSources.length + backgroundSources.length + pendingLeads.length > 0;

  return {
    enabled: true,
    status: hasAnyResult ? 'has_results' as const : 'no_reliable_sources' as const,
    verifiedSources,
    backgroundSources,
    pendingLeads,
    unableToConfirm: unableToConfirm.length > 0 ? unableToConfirm : (hasAnyResult ? [] : [noReliableSourcesMessage]),
  };
}

function normalizeReport(params: {
  parsed: any;
  originalContent: string;
  mode: AnalysisMode;
  meta: any;
  factCheckSources: Awaited<ReturnType<typeof searchWeb>>;
  searchEnabled: boolean;
}): AnalysisResult {
  const { parsed, mode, meta, factCheckSources } = params;
  const reportLanguage = normalizeReportLanguage(meta.reportLanguage);
  const articleUrl = normalizeSourceUrl(meta.sourceUrl);
  const externalSources = factCheckSources.filter(source => normalizeSourceUrl(source.url) !== articleUrl);
  const onlineVerification = normalizeOnlineVerification(parsed, externalSources, reportLanguage, params.searchEnabled);
  const accepted = [...onlineVerification.verifiedSources, ...onlineVerification.backgroundSources, ...onlineVerification.pendingLeads];
  const scores = getScores(parsed);
  const readingUtility = getReadingUtility(parsed);
  const timeAssessment = {
    publishedAt: normalizePublishedAt(parsed?.timeAssessment?.publishedAt || parsed?.time_assessment?.published_at),
    basis: String(parsed?.timeAssessment?.basis || parsed?.time_assessment?.basis || '模型未能给出可靠发布时间依据。'),
    confidence: normalizePublishedAtConfidence(parsed?.timeAssessment?.confidence || parsed?.time_assessment?.confidence),
  };
  const baseMeta = {
    title: meta.title,
    source: meta.source,
    ...(meta.sourceUrl ? { sourceUrl: meta.sourceUrl } : {}),
    publishedAt: timeAssessment.publishedAt,
    publishedAtSource: 'ai_assessed' as const,
    publishedAtConfidence: timeAssessment.confidence,
    modelName: meta.modelName,
    reasoningDepth: meta.reasoningDepth,
    analysisMode: mode,
    reportLanguage,
    createdAt: meta.createdAt,
    viewCount: meta.viewCount,
    isPublic: meta.isPublic,
    timeAssessment,
  };

  if (mode === 'quick') {
    const report = {
      reportType: 'quick' as const,
      methodology: '观隅九镜审读法' as const,
      meta: baseMeta,
      originalReading: String(parsed.originalReading || parsed.original_reading || parsed.newsSummary || parsed.news_summary || '当前材料不足，无法形成可靠速读。'),
      coreClaim: String(parsed.coreClaim || parsed.core_claim || parsed.surface_narrative || '原文核心主张需要结合全文继续确认。'),
      newsSummary: String(parsed.newsSummary || parsed.news_summary || '当前材料不足，无法形成可靠摘要。'),
      oneSentenceJudgment: String(parsed.oneSentenceJudgment || parsed.one_sentence_conclusion || '需要结合更多来源核验报道中的关键信息缺口。'),
      readingValue: '材料不足' as const,
      readingValueReason: String(parsed.readingValueReason || parsed.reading_value_reason || (!reportLanguage.startsWith('zh-')
        ? 'Reading value reflects expected information gain and public relevance; evidence quality separately determines how cautiously the article should be read.'
        : '阅读价值反映预期信息收益和公共关联度；证据质量另行决定阅读时需要保持何种审慎程度。')),
      readingUtility,
      scores,
      quickSignals: {
        mostCredibleInfo: String(parsed.quickSignals?.mostCredibleInfo || parsed.quick_signals?.most_credible_info || '原文明确出现、可直接定位到文本的事实信息相对更可信。'),
        biggestGap: String(parsed.quickSignals?.biggestGap || parsed.quick_signals?.biggest_gap || '原文缺少能支撑核心结论的关键数据或原始材料。'),
        narrativeToWatch: String(parsed.quickSignals?.narrativeToWatch || parsed.quick_signals?.narrative_to_watch || '需要警惕把表态、愿景或单方说法包装成已验证成效。'),
      },
      mainNarrativeIssues: asArray(parsed.mainNarrativeIssues || parsed.key_findings).slice(0, 3).map((item, index) =>
        normalizeJudgment(item, `主要叙事问题 ${index + 1}`, false)
      ),
      mainInformationGaps: asArray(parsed.mainInformationGaps || parsed.major_information_gaps).slice(0, 3).map((item, index) =>
        normalizeGap(item, `主要信息缺口 ${index + 1}`)
      ),
      questionsToAsk: asArray<string>(parsed.questionsToAsk || parsed.questions_to_ask_next).slice(0, 3),
      quickConclusion: String(parsed.quickConclusion || parsed.quick_conclusion || '可以先略读原文，重点核对核心数据、原始材料和当事方回应，不宜直接把报道中的成效判断视为已验证事实。'),
      riskNotice: String(parsed.riskNotice || '本报告的不确定性主要来自原文证据缺口、外部核验不足和推断链条限制；它影响读者对报道完整性、相关主体责任和后续行动的判断，应通过原始材料、多方报道和当事方回应继续核验。'),
    };
    const readWorth = computeReadWorth(report);
    return { ...report, readingValue: readWorth.label, read_worth: readWorth };
  }

  const report = {
    reportType: 'deep' as const,
    methodology: '观隅九镜审读法' as const,
    meta: baseMeta,
    generationScope: String(parsed.generationScope || parsed.report_meta?.generated_scope || '基于用户提供原文、账号配置和可用联网线索生成；不替用户断言新闻真假。'),
    scoreExplanation: String(parsed.scoreExplanation || parsed.report_meta?.scoring_note || (!reportLanguage.startsWith('zh-')
      ? 'Scores describe reporting structure and evidence state. They do not determine whether a news report is true or false. Higher credibility, completeness, and evidence strength are positive; higher narrative steering and speculation uncertainty require more caution.'
      : '评分用于衡量报道结构与证据状态，不等同于判断新闻真假。可信度越高表示越可信，信息完整度越高表示信息越完整，叙事倾向性越高表示引导性越强，证据强度越高表示证据越充分，推测不确定性越高表示越需要补充核验。')),
    sourceInterpretation: {
      whatItSays: String(parsed.sourceInterpretation?.whatItSays || parsed.source_interpretation?.what_it_says || parsed.newsSummary || parsed.news_summary || '当前材料不足，无法形成可靠原文解读。'),
      coreClaims: stringArray(parsed.sourceInterpretation?.coreClaims || parsed.source_interpretation?.core_claims, [String(parsed.oneSentenceConclusion || parsed.one_sentence_conclusion || '原文核心主张需要结合全文继续确认。')]),
      mainActors: stringArray(parsed.sourceInterpretation?.mainActors || parsed.source_interpretation?.main_actors, ['原文涉及的主要主体需要结合正文继续识别。']),
      keyEvidence: stringArray(parsed.sourceInterpretation?.keyEvidence || parsed.source_interpretation?.key_evidence, ['当前材料不足，无法形成可靠证据归纳。']),
      narrativeStyle: String(parsed.sourceInterpretation?.narrativeStyle || parsed.source_interpretation?.narrative_style || '原文叙事方式需要结合措辞和材料来源继续判断。'),
      likelyReaderImpression: String(parsed.sourceInterpretation?.likelyReaderImpression || parsed.source_interpretation?.likely_reader_impression || '读者最可能带走的印象需要结合标题、摘要和重点段落判断。'),
    },
    newsSummary: String(parsed.newsSummary || parsed.news_summary || '当前材料不足，无法形成可靠摘要。'),
    oneSentenceConclusion: String(parsed.oneSentenceConclusion || parsed.one_sentence_conclusion || '需要结合更多来源核验报道中的关键信息缺口。'),
    readingValue: '材料不足' as const,
    readingValueReason: String(parsed.readingValueReason || parsed.reading_value_reason || (!reportLanguage.startsWith('zh-')
      ? 'Reading value reflects public importance, information gain, uniqueness, explanatory depth, actionability, and information density. Evidence quality is shown separately as reading guidance.'
      : '阅读价值由公共重要性、信息增量、独特性、解释深度、行动参考价值和信息密度决定；证据质量另行作为阅读提示展示。')),
    readingUtility,
    scores,
    scoreReasons: {
      credibility: String(parsed.scoreReasons?.credibility || parsed.score_summary?.score_reasoning?.credibility_score || '当前材料不足，无法形成可靠判断。'),
      informationCompleteness: String(parsed.scoreReasons?.informationCompleteness || parsed.score_summary?.score_reasoning?.information_completeness_score || '当前材料不足，无法形成可靠判断。'),
      narrativeBias: String(parsed.scoreReasons?.narrativeBias || parsed.score_summary?.score_reasoning?.narrative_bias_score || '当前材料不足，无法形成可靠判断。'),
      evidenceStrength: String(parsed.scoreReasons?.evidenceStrength || parsed.score_summary?.score_reasoning?.evidence_strength_score || '当前材料不足，无法形成可靠判断。'),
      speculationRisk: String(parsed.scoreReasons?.speculationRisk || parsed.score_summary?.score_reasoning?.speculation_risk_score || '当前材料不足，无法形成可靠判断。'),
    },
    normalReaderGuide: String(parsed.normalReaderGuide || parsed.normal_reader_guide || '普通读者应先区分原文明确事实、合理推断和待验证假设；重点查看原始材料、关键数据和当事方回应，不要把报道叙事直接等同于事实全貌。'),
    conclusionLayers: {
      confirmed: stringArray(parsed.conclusionLayers?.confirmed || parsed.conclusion_layers?.confirmed, ['原文中明确出现的事实可以作为文本内信息理解，但仍不等于外部事实已核验。']),
      reasonableDoubts: stringArray(parsed.conclusionLayers?.reasonableDoubts || parsed.conclusion_layers?.reasonable_doubts, ['对原文未披露的关键数据、因果链条和利益关系可以保持合理怀疑。']),
      cannotJudgeYet: stringArray(parsed.conclusionLayers?.cannotJudgeYet || parsed.conclusion_layers?.cannot_judge_yet, ['缺少原始材料、多方来源或当事方回应前，不宜形成确定结论。']),
    },
    keyFindings: asArray(parsed.keyFindings || parsed.key_findings).slice(0, 3).map((item, index) => {
      const references = normalizeEvidenceReferences(item, params.originalContent, accepted);
      const relevantToFinding = articleSourceRelevance(String(item?.title || ''), String(item?.content || item?.detail || ''));
      const hasVerifiedReference = onlineVerification.verifiedSources.some(source =>
        references.sourceUrls.some(url => normalizeSourceUrl(url) === source.url) && relevantToFinding(source.note),
      );
      const finding = normalizeJudgment(item, `关键发现 ${index + 1}`, hasVerifiedReference);
      if (finding.verificationStatus === 'partially_supported' && !hasVerifiedReference && !references.originalQuote) {
        finding.verificationStatus = 'pending_verification';
      }
      return { ...finding, ...references };
    }),
    supportingEvidence: asArray(parsed.supportingEvidence || parsed.narrative_supporting_evidence).map((item: any) => ({
      content: String(item?.content || item?.detail || '当前材料不足，无法形成可靠判断。'),
      supportsNarrative: String(item?.supportsNarrative || item?.original_basis || '支撑原文主要叙事。'),
      evidenceGrade: normalizeEvidenceGrade(item?.evidenceGrade || item?.evidence_grade),
      verificationStatus: normalizeClaimStatus(item?.verificationStatus || item?.verification_status || 'source_supported', false),
      limitation: String(item?.limitation || item?.verification_method || '仍需核验原始材料或多方来源。'),
    })),
    informationGaps: asArray(parsed.informationGaps || parsed.major_information_gaps).map((item, index) =>
      normalizeGap(item, `主要信息缺口 ${index + 1}`)
    ),
    stakeholderRelations: asArray(parsed.stakeholderRelations).map((item: any) => ({
      role: String(item?.role || item?.actor || '相关主体'),
      possibleBenefit: String(item?.possibleBenefit || item?.possible_interest_or_cost || '原文未披露，需进一步核验。'),
      possibleCost: String(item?.possibleCost || '原文未披露，需进一步核验。'),
      judgmentType: normalizeJudgmentType(item?.judgmentType || item?.judgment_type),
      speculationRisk: normalizeRisk(item?.speculationRisk || item?.speculation_risk),
      pendingVerification: String(item?.pendingVerification || item?.verification_method || '核对资金、政策、职责边界、公开数据或当事方回应。'),
    })),
    alternativeExplanations: asArray(parsed.alternativeExplanations).slice(0, 4).map((item: any) => ({
      explanation: String(item?.explanation || '当前材料不足，无法形成可靠判断。'),
      reasonableness: item?.reasonableness === '高' || item?.reasonableness === '低' ? item.reasonableness : '中',
      currentEvidenceStatus: String(item?.currentEvidenceStatus || item?.current_evidence || '证据有限，需继续核验。'),
      speculationRisk: normalizeRisk(item?.speculationRisk || item?.speculation_risk),
      neededVerification: String(item?.neededVerification || item?.verification_method || '寻找原始材料、数据和对比报道验证该解释。'),
    })),
    evidenceVerificationSummary: {
      strongestEvidence: String(parsed.evidenceVerificationSummary?.strongestEvidence || '当前材料不足，无法形成可靠判断。'),
      weakestEvidence: String(parsed.evidenceVerificationSummary?.weakestEvidence || '当前材料不足，无法形成可靠判断。'),
      sourceSupportedClaims: asArray<string>(parsed.evidenceVerificationSummary?.sourceSupportedClaims),
      // The model does not provide a claim-to-source mapping. Keep this list
      // conservative instead of presenting unbound model text as verified.
      externallyVerifiedClaims: [],
      pendingVerificationClaims: asArray<string>(parsed.evidenceVerificationSummary?.pendingVerificationClaims),
      unableToVerifyClaims: asArray<string>(parsed.evidenceVerificationSummary?.unableToVerifyClaims),
    },
    verificationRoadmap: asArray(parsed.verificationRoadmap).slice(0, 6).map((item: any) => ({
      question: String(item?.question || item?.target || '需要继续验证的问题'),
      materialType: String(item?.materialType || item?.material_type || '多源报道') as any,
      whyItMatters: String(item?.whyItMatters || item?.why_needed || '该材料会影响对报道结构和证据状态的判断。'),
      priority: item?.priority === '高' || item?.priority === '低' ? item.priority : '中',
    })),
    questionsToAsk: asArray<string>(parsed.questionsToAsk || parsed.questions_to_ask_next).slice(0, 5),
    cannotConclude: stringArray(parsed.cannotConclude || parsed.cannot_conclude || parsed.evidenceVerificationSummary?.unableToVerifyClaims, ['不能据此直接判断报道结论完全成立，也不能据此推出相反事实。']),
    onlineVerification,
    riskNotice: String(parsed.riskNotice || '本报告的不确定性主要来自原文证据缺口、外部核验不足和推断链条限制；它影响读者对报道完整性、相关主体责任和后续行动的判断，应通过原始材料、多方报道和当事方回应继续核验。'),
  };
  const readWorth = computeReadWorth(report);
  const emphasisSources = [report.newsSummary, report.oneSentenceConclusion, report.riskNotice,
    ...Object.values(report.scoreReasons), ...report.keyFindings.flatMap(finding => [finding.title, finding.content])];
  const emphasisPhrases = normalizeEmphasisPhrases(parsed.emphasisPhrases)
    .filter(phrase => emphasisSources.some(source => source?.includes(phrase)));
  const readerArticle = normalizeReaderArticle(parsed.readerArticle, report, params.originalContent);
  const readerProse = readerArticle && !hasUnexpectedReportProse(readerArticle, reportLanguage) ? readerArticle : undefined;
  return { ...report, readerArticle: readerProse, emphasisPhrases, readingValue: readWorth.label, read_worth: readWorth };
}

function buildSearchContext(sources: Awaited<ReturnType<typeof searchWeb>>): string {
  return sources
    .map((source, index) => `${index + 1}. ${source.title}\n搜索服务：${source.provider || 'unknown'}\n链接：${source.url}${source.publishedAt ? `\n来源发布时间：${source.publishedAt}` : ''}${source.snippet ? `\n依据摘录：${source.snippet}` : ''}\n核验使用要求：只能支持与该来源标题、链接和摘录直接相关的判断；无法直接支持的判断必须写“暂无法核验”。`)
    .join('\n\n');
}

function buildSearchOptions(params: {
  usageSource: UsageSource;
  userSettings: any;
  appSetting: any;
  reportLanguage: ReportLanguage;
}): WebSearchOptions {
  if (!paidSearchAllowed()) return { provider: 'free', locale: params.reportLanguage };
  const useOwnApi = params.usageSource === 'custom';
  const deepseek = useOwnApi ? personalDeepseekSearchOptions(params.userSettings, params.reportLanguage) : null;
  if (deepseek) return deepseek;
  const adminTavilyKey = params.appSetting?.adminTavilyApiKeyEncrypted
    ? decryptSecret(params.appSetting.adminTavilyApiKeyEncrypted)
    : (process.env.TAVILY_API_KEY || '');
  const adminSerperKey = params.appSetting?.adminSerperApiKeyEncrypted
    ? decryptSecret(params.appSetting.adminSerperApiKeyEncrypted)
    : (process.env.SERPER_API_KEY || '');
  const hasAdminTavily = Boolean(adminTavilyKey && (params.appSetting?.enableAdminTavilySearch || params.appSetting?.adminTavilyApiKeyEncrypted || process.env.TAVILY_API_KEY));
  const hasAdminSerper = Boolean(adminSerperKey && (params.appSetting?.enableAdminSerperSearch || params.appSetting?.adminSerperApiKeyEncrypted || process.env.SERPER_API_KEY));
  const tavilyApiKey = useOwnApi
    ? (params.userSettings?.enableTavilySearch && params.userSettings?.tavilyApiKeyEncrypted
        ? decryptSecret(params.userSettings.tavilyApiKeyEncrypted)
        : '')
    : (hasAdminTavily ? adminTavilyKey : '');
  const serperApiKey = useOwnApi
    ? (params.userSettings?.enableSerperSearch && params.userSettings?.serperApiKeyEncrypted
        ? decryptSecret(params.userSettings.serperApiKeyEncrypted)
        : '')
    : (hasAdminSerper ? adminSerperKey : '');
  const tavilySearchDepth = useOwnApi ? (params.userSettings?.tavilySearchDepth || 'basic') : 'basic';

  if (tavilyApiKey && serperApiKey) {
    return {
      provider: 'multi',
      tavilyApiKey,
      serperApiKey,
      tavilySearchDepth,
      locale: params.reportLanguage,
    };
  }
  if (tavilyApiKey) {
    return {
      provider: 'tavily',
      tavilyApiKey,
      tavilySearchDepth,
      locale: params.reportLanguage,
    };
  }
  if (serperApiKey) {
    return { provider: 'serper', serperApiKey, locale: params.reportLanguage };
  }
  return { provider: 'free', locale: params.reportLanguage };
}

function eventTimelineQuery(event: string, reportLanguage: ReportLanguage) {
  if (!event) return '';
  return event + (reportLanguage.startsWith('zh-') ? ' 事件经过 官方通报 最新进展' : ' event timeline official response latest developments');
}

async function buildDeepSearchGroups(core: string, language: ReportLanguage, searchOptions: WebSearchOptions) {
  if (!core) return [];
  const timelineQuery = eventTimelineQuery(core, language);
  const queries = !language.startsWith('zh-')
    ? [
        `${core} primary sources official data policy documents`,
        `${core} independent reporting background data context`,
        timelineQuery,
      ]
    : [
        `${core} 原始材料 官方数据 政策 原文`,
        `${core} 多方报道 背景 数据 争议`,
        timelineQuery,
      ];

  return Promise.all(queries.filter(Boolean).map((query) => searchWeb(query.slice(0, 260), 3, searchOptions)));
}

function modelErrorMessage({ status, errorCode }: ModelInvocationResult, usageSource: UsageSource) {
  const scope = usageSource === 'custom' ? '你的个人模型配置' : '本次选择的平台模型配置';
  if (errorCode === 'timeout' || status === 408 || status === 504) return `${scope}响应超时。可以降低推理深度或换用响应更快的模型。`;
  if (errorCode === 'network_error') return `无法连接${scope}的服务，请检查 Base URL 和服务状态。`;
  if (status === 400 || status === 413 || status === 422) return `${scope}拒绝了分析请求。请检查模型是否支持结构化报告、上下文长度和联网模式，或换用其他模型。`;
  if (status === 401 || status === 403) {
    return `${scope}的 API Key 无效、未生效或没有调用权限，请检查密钥是否完整、是否填入了正确账号，以及模型服务商是否已启用该 Key。`;
  }
  if (status === 404) {
    return `${scope}中的模型名称或接口地址不可用，请检查模型名和 Base URL。`;
  }
  if (status === 402) return `${scope}的服务商余额不足，请检查上游账户额度。`;
  if (status === 429) {
    return `${scope}触发了上游限流或额度不足，请稍后重试或更换可用额度。`;
  }
  if (status >= 500) {
    return `模型服务暂时不可用或上游通道异常，请稍后重试。`;
  }
  return `模型审视调用失败 (状态码 ${status})。`;
}

type AnalyzeExecutionContext = {
  jobId?: string;
  platformModelSnapshotJson?: string | null;
  creditCostCents?: number;
  requestedSource?: 'platform' | 'custom';
  personalFingerprint?: string;
  completeAudit?: (tx: Prisma.TransactionClient, auditId: string) => Promise<void>;
};

export async function handleAnalyze(userId: string, body: any, executionContext: AnalyzeExecutionContext = {}) {
  const startedAt = Date.now();
  // Analyze entry points have a 300-second execution limit. Leave room to settle usage and save.
  const modelDeadline = startedAt + 285_000;
  let usageReservation: UsagePlan | null = null;
  let failureRecorder: ((code: string) => Promise<void>) | null = null;
  const releaseReservation = async () => {
    if (!usageReservation) return;
    const reservation = usageReservation;
    usageReservation = null;
    await refundAnalysisUsage(reservation).catch((error) => console.error('Refund analysis usage failed:', error));
  };
  try {
    await ensureRuntimeSchema();
    const [userSettings, appSetting] = await Promise.all([
      prisma.userSettings.findUnique({
        where: { userId },
      }),
      getOrCreateAppSetting(),
    ]);

    const { source, focus, reportLanguage } = body;
    const imported = typeof body.content === 'string' ? articleFromGuanyuExport(body.content) : null;
    const content = imported?.content || body.content;
    const title = imported?.title || body.title;
    const sourceUrl = body.sourceUrl || imported?.url;
    const internalJobId = String(executionContext.jobId || '').trim().slice(0, 120);
    const isInternalRequest = Boolean(internalJobId);

    assertArticleText(content, String(title || ''));

    const truncatedContent = content.slice(0, MAX_NEWS_CONTENT_LENGTH);
    const sourceContentIsWeb = /^https?:\/\/[^\s]+$/i.test(String(sourceUrl || '').trim());
    const userReasoningDepth = normalizeThinkingDepthCore(userSettings?.defaultReasoningDepth);
    const actualAnalysisMode = 'deep' as AnalysisMode;
    const actualReportLanguage = normalizeReportLanguage(reportLanguage || userSettings?.defaultReportLanguage);
    const actualReportTone = normalizeReportTone(isInternalRequest ? body.reportTone : userSettings?.defaultReportTone);
    const actualIsPublic = userSettings?.defaultIsPublic !== undefined ? userSettings.defaultIsPublic : false;
    let selectedPlatformSnapshot: PlatformModelSnapshot | null = null;
    let modelConfig: { apiKey: string; modelName: string; baseURL: string; provider: PlatformModelSnapshot['provider'] };
    let actualReasoningDepth = userReasoningDepth;
    const requestedSource = isInternalRequest
      ? (executionContext.requestedSource === 'custom' ? 'custom' : 'platform')
      : (userSettings?.modelSource === 'custom' ? 'custom' : 'platform');

    if (requestedSource === 'platform') {
      selectedPlatformSnapshot = isInternalRequest
        ? decodePlatformModelSnapshot(executionContext.platformModelSnapshotJson)
        : platformModelSnapshot(await resolvePlatformModel({
            userDefaultId: userSettings?.defaultPlatformModelConfigId,
            operation: 'analysis',
          }));
      if (!selectedPlatformSnapshot) {
        return NextResponse.json({ error: '任务中的平台模型快照无效，本次未扣除点数。' }, { status: 409 });
      }
      const apiKey = await resolvePlatformModelApiKey(selectedPlatformSnapshot);
      if (!apiKey) return NextResponse.json({ error: '所选平台模型未配置可用的 API Key，请联系管理员。' }, { status: 503 });
      modelConfig = { apiKey, provider: selectedPlatformSnapshot.provider, modelName: selectedPlatformSnapshot.modelId, baseURL: selectedPlatformSnapshot.baseUrl };
      actualReasoningDepth = normalizeThinkingDepthCore(selectedPlatformSnapshot.reasoningDepth);
      const expectedCostCents = operationCostCents('analysis', selectedPlatformSnapshot.multiplierBps);
      if (isInternalRequest && Number(executionContext.creditCostCents) !== expectedCostCents) {
        return NextResponse.json({ error: '任务点数快照校验失败，本次未扣除点数。' }, { status: 409 });
      }
      const planOptions = {
        platformCostCents: expectedCostCents,
        modelSnapshot: {
          configId: selectedPlatformSnapshot.configId,
          displayName: selectedPlatformSnapshot.displayName,
          modelName: selectedPlatformSnapshot.modelId,
          multiplierBps: selectedPlatformSnapshot.multiplierBps,
          configVersion: selectedPlatformSnapshot.configVersion,
        },
      };
      usageReservation = isInternalRequest
        ? await buildUsagePlan(userId, actualAnalysisMode, 'platform', planOptions)
        : await reserveAnalysisUsage(userId, actualAnalysisMode, 'platform', planOptions);
    } else {
      if (executionContext.personalFingerprint && (!userSettings || personalModelFingerprint(userSettings) !== executionContext.personalFingerprint)) {
        return NextResponse.json({ error: '个人模型配置已变更，请重新提交审视任务。' }, { status: 422 });
      }
      const customPlan = await buildUsagePlan(userId, actualAnalysisMode, 'custom');
      modelConfig = chooseModelConfig({ usageSource: customPlan.source, userSettings, appSetting });
      if (!modelConfig.apiKey || !modelConfig.modelName || !modelConfig.baseURL) {
        return NextResponse.json({ error: '自定义 API 配置不完整，请在账号管理中保存模型名称、接口地址和 API Key。' }, { status: 400 });
      }
      usageReservation = isInternalRequest
        ? customPlan
        : await reserveAnalysisUsage(userId, actualAnalysisMode, 'custom');
    }
    const usagePlan = usageReservation;
    usagePlan.idempotencyKey = internalJobId ? `analysis-job:${internalJobId}` : `analysis-request:${crypto.randomUUID()}`;
    const configuredAdminBaseURL = process.env.OPENAI_BASE_URL;
    const allowPrivateAdminEndpoint = usagePlan.source !== 'custom'
      && process.env.ALLOW_PRIVATE_ADMIN_LLM === 'true'
      && Boolean(configuredAdminBaseURL)
      && modelConfig.baseURL.replace(/\/$/, '') === configuredAdminBaseURL!.replace(/\/$/, '');
    const configuredSearchMode = effectiveSearchMode(selectedPlatformSnapshot?.searchMode || 'platform');
    const nativeSearchEnabled = usagePlan.source === 'platform' && configuredSearchMode === 'native';
    const agentSearchEnabled = usagePlan.source === 'platform'
      ? configuredSearchMode === 'agent'
      : customWebResearchEnabled();
    const externalSearchCounts: Record<string, number> = {};
    const deepseekOptions = selectedPlatformSnapshot
      ? await platformDeepseekSearchOptions(selectedPlatformSnapshot, actualReportLanguage)
      : personalDeepseekSearchOptions(userSettings, actualReportLanguage);
    const searchOptions: WebSearchOptions = deepseekOptions && (agentSearchEnabled || configuredSearchMode === 'platform')
      ? deepseekOptions
      : agentSearchEnabled
      ? { provider: 'free', locale: actualReportLanguage }
      : usagePlan.source === 'platform' && !['platform', 'agent'].includes(configuredSearchMode)
      ? { provider: 'none' as const, locale: actualReportLanguage }
      : buildSearchOptions({ usageSource: usagePlan.source, userSettings, appSetting, reportLanguage: actualReportLanguage });
    searchOptions.onRequest = (provider) => { externalSearchCounts[provider] = (externalSearchCounts[provider] || 0) + 1; };
    const sourceIsRelevant = articleSourceRelevance(title || '', truncatedContent);
    const webResearch = agentSearchEnabled ? new WebResearchSession({ searchOptions, relevantToArticle: sourceIsRelevant }) : undefined;
    const searchQuery = articleSearchKeywords(title || '', truncatedContent);
    const factCheckSources = searchQuery && !agentSearchEnabled ? await searchWeb(searchQuery, 5, searchOptions) : [];
    const deepSources = actualAnalysisMode === 'deep' && !agentSearchEnabled && !nativeSearchEnabled && searchOptions.provider !== 'none'
      ? (await buildDeepSearchGroups(searchQuery, actualReportLanguage, searchOptions)).flat()
      : [];
    // Native citations can contain just URLs. Fetch public snippets so a
    // timeline can cite text the application actually received.
    const nativeTimelineQuery = nativeSearchEnabled ? eventTimelineQuery(searchQuery, actualReportLanguage) : '';
    const nativeTimelineSources = nativeTimelineQuery
      ? await searchWeb(nativeTimelineQuery, 5, { provider: 'free', locale: actualReportLanguage, onRequest: searchOptions.onRequest })
      : [];
    const allSearchSources = [...factCheckSources, ...deepSources, ...nativeTimelineSources]
      .filter(item => sourceIsRelevant([item.title, item.snippet].join(' ')));
    let webSearchContext = buildSearchContext(allSearchSources);
    const platformSearchRequestCount = agentSearchEnabled || searchOptions.provider === 'none' || !searchQuery
      ? 0
      : 4 * (searchOptions.provider === 'multi' ? 2 : 1);
    let searchSourceCounts = allSearchSources.reduce<Record<string, number>>((counts, item) => {
      const provider = item.provider || 'unknown';
      counts[provider] = (counts[provider] || 0) + 1;
      return counts;
    }, {});
    console.info('[web-search]', JSON.stringify({
      provider: searchOptions.provider || 'none',
      resultCount: allSearchSources.length,
      sourceCounts: searchSourceCounts,
    }));

    const promptInput = {
      title: title || '未知标题',
      source: source || '未知来源',
      content: truncatedContent,
      focus,
      mode: actualAnalysisMode,
      reasoningDepth: actualReasoningDepth,
      reportLanguage: actualReportLanguage,
      reportTone: actualReportTone,
      webSearchContext,
      sourceUrl: sourceContentIsWeb ? String(sourceUrl).trim().slice(0, 2048) : undefined,
    };
    const { system, user: userPrompt } = buildPrompt(promptInput);

    let usedFallbackPrompt = false;
    const outputTokenBudget = getModelOutputTokenBudget(actualReasoningDepth);
    let totalRuntimeUsage: RuntimeUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, nativeSearchRequests: 0 };
    const addRuntimeUsage = (usage: RuntimeUsage) => {
      totalRuntimeUsage = {
        inputTokens: totalRuntimeUsage.inputTokens + usage.inputTokens,
        outputTokens: totalRuntimeUsage.outputTokens + usage.outputTokens,
        cacheReadTokens: totalRuntimeUsage.cacheReadTokens + usage.cacheReadTokens,
        nativeSearchRequests: totalRuntimeUsage.nativeSearchRequests + usage.nativeSearchRequests,
        webSearchRequests: (totalRuntimeUsage.webSearchRequests || 0) + (usage.webSearchRequests || 0),
      };
    };
    const recordFailedUsage = async (errorCode: string) => {
      await recordModelUsage({
        userId,
        jobId: internalJobId || null,
        operation: 'analysis',
        status: 'failed',
        source: usagePlan.source,
        snapshot: selectedPlatformSnapshot,
        creditCostCents: 0,
        usage: totalRuntimeUsage,
        platformSearchRequests: platformSearchRequestCount,
        externalSearchCounts,
        durationMs: Date.now() - startedAt,
        errorCode,
      }).catch((error) => console.error('Record failed model usage failed:', error));
    };
    failureRecorder = recordFailedUsage;
    const invoke = async (invocationSystem: string, invocationPrompt: string, options: { timeoutMs: number; nativeSearch?: boolean; compact?: boolean; allowResearch?: boolean }) => {
      const result = await invokeModel({
        provider: modelConfig.provider,
        baseUrl: modelConfig.baseURL,
        apiKey: modelConfig.apiKey,
        modelId: modelConfig.modelName,
        reasoningDepth: options.compact ? 'none' : actualReasoningDepth,
        system: invocationSystem,
        userPrompt: invocationPrompt,
        timeoutMs: Math.max(1, Math.min(options.timeoutMs, modelDeadline - Date.now())),
        maxTokens: options.compact ? Math.min(8_000, outputTokenBudget) : outputTokenBudget,
        jsonMode: !options.compact,
        nativeSearch: options.nativeSearch || false,
        webResearch: options.allowResearch === false ? undefined : webResearch,
        allowPrivateAddress: allowPrivateAdminEndpoint,
      });
      addRuntimeUsage(result.usage);
      // A shared session spans fallback/repair invocations; its search count is
      // cumulative, whereas token usage is specific to each model invocation.
      if (webResearch) totalRuntimeUsage.webSearchRequests = webResearch.searchRequests;
      for (const sourceItem of result.sources) {
        if (!sourceIsRelevant([sourceItem.title, sourceItem.snippet].join(' '))) continue;
        const existing = allSearchSources.find((item) => item.url === sourceItem.url);
        if (!existing) {
          allSearchSources.push({ title: sourceItem.title, url: sourceItem.url, snippet: sourceItem.snippet || '', provider: sourceItem.provider });
        } else if (sourceItem.provider === 'webpage') {
          Object.assign(existing, { title: sourceItem.title, snippet: sourceItem.snippet || '', provider: sourceItem.provider });
        }
      }
      webSearchContext = buildSearchContext(allSearchSources);
      promptInput.webSearchContext = webSearchContext;
      searchSourceCounts = allSearchSources.reduce<Record<string, number>>((counts, item) => {
        const provider = item.provider || 'unknown';
        counts[provider] = (counts[provider] || 0) + 1;
        return counts;
      }, {});
      return result;
    };
    const primaryTimeout = Math.min(getAnalysisTimeoutMs(process.env.GUANYU_LLM_TIMEOUT_MS), modelDeadline - Date.now() - 35_000);
    let llmResult = await invoke(system, userPrompt, { timeoutMs: primaryTimeout, nativeSearch: nativeSearchEnabled });
    let validation = checkAnalysisOutput(llmResult, truncatedContent);
    const researchRejected = (nativeSearchEnabled || agentSearchEnabled) && [400, 413, 422].includes(llmResult.status);
    const oversized = [400, 413, 422].includes(llmResult.status) && outputTokenBudget > 8_000;
    if (!validation.ok && (validation.retry || researchRejected || oversized) && modelDeadline - Date.now() > 2_000) {
      console.info('[analysis] Retrying model output', { code: validation.code });
      usedFallbackPrompt = true;
      const fallback = buildCompactFallbackPrompt(promptInput);
      llmResult = await invoke(fallback.system, fallback.user, {
        timeoutMs: 75_000, compact: true,
        allowResearch: false,
      });
      validation = checkAnalysisOutput(llmResult, truncatedContent);
    }

    if (!validation.ok) {
      await recordFailedUsage(validation.code);
      await releaseReservation();
      if ('articleError' in validation && validation.articleError) {
        const { code, status, message } = validation.articleError;
        return NextResponse.json({ error: message, code }, { status });
      }
      const error = !llmResult.ok
        ? modelErrorMessage(llmResult, usagePlan.source)
        : '模型返回的报告不完整或格式无效，未生成报告、未扣分析点数。请重试。';
      return NextResponse.json({ error, code: validation.code }, { status: llmResult.status === 429 ? 429 : 502 });
    }

    let parsedJSON = validation.report;
    const sourceCleanup = applyModelSourceCleanup(truncatedContent, parsedJSON.sourceCleanup, sourceContentIsWeb);
    if (actualReportLanguage !== 'zh-CN' && hasUnexpectedReportProse({ ...parsedJSON, readerArticle: undefined }, actualReportLanguage)) {
      const localizedResult = modelDeadline - Date.now() > 2_000 ? await invoke(
        buildReportLanguageSystemGuard(actualReportLanguage),
        buildReportLanguageJsonRepairPrompt({ ...parsedJSON, readerArticle: undefined }, actualReportLanguage),
        { timeoutMs: 90_000, compact: true, allowResearch: false },
      ) : null;
      const localized = localizedResult && checkAnalysisOutput(localizedResult, truncatedContent);
      if (!localized?.ok || hasUnexpectedReportProse({ ...localized.report, readerArticle: undefined }, actualReportLanguage)) {
        await recordFailedUsage('language_repair_failed');
        await releaseReservation();
        return NextResponse.json({ error: getLanguageRepairErrorMessage(actualReportLanguage) }, { status: 502 });
      }
      // The localization pass can translate prose, but it must not alter validated scores or the input check.
      parsedJSON = {
        ...localized.report,
        readerArticle: parsedJSON.readerArticle,
        scores: parsedJSON.scores,
        readingUtility: parsedJSON.readingUtility,
        inputAssessment: parsedJSON.inputAssessment,
      };
    }

    const createdAt = new Date().toISOString();
    const normalizedResult = normalizeReport({
      parsed: parsedJSON,
      originalContent: sourceCleanup.content,
      mode: actualAnalysisMode,
      factCheckSources: allSearchSources,
      searchEnabled: nativeSearchEnabled || searchOptions.provider !== 'none',
      meta: {
        title: title || '未命名新闻标题',
        source: source || '未知来源',
        ...(sourceContentIsWeb ? { sourceUrl: String(sourceUrl).trim().slice(0, 2048) } : {}),
        modelName: selectedPlatformSnapshot?.displayName || modelConfig.modelName,
        reasoningDepth: actualReasoningDepth,
        reportLanguage: actualReportLanguage,
        createdAt,
        viewCount: 0,
        isPublic: actualIsPublic,
      },
    }) as any;

    normalizedResult.eventTimeline = normalizeReportTimeline(
      parsedJSON.eventTimeline,
      allSearchSources.filter(source => normalizeSourceUrl(source.url) !== normalizeSourceUrl(promptInput.sourceUrl)),
      createdAt,
      nativeSearchEnabled || searchOptions.provider !== 'none',
    );

    normalizedResult.generationMeta = {
      usedCompactFallback: usedFallbackPrompt,
      hasWebSearchContext: Boolean(webSearchContext),
      searchProvider: usedFallbackPrompt && (agentSearchEnabled || nativeSearchEnabled) && !allSearchSources.length
        ? 'none' : agentSearchEnabled ? 'agent'
        : usagePlan.source === 'platform' && configuredSearchMode === 'native'
        ? `${selectedPlatformSnapshot?.provider || 'model'}-native`
        : searchOptions.provider || 'none',
      searchResultCount: allSearchSources.length,
      searchSourceCounts,
      usageSource: usagePlan.source,
      pointCost: usagePlan.costPoints,
      platformModelConfigId: selectedPlatformSnapshot?.configId || null,
      modelDisplayName: selectedPlatformSnapshot?.displayName || modelConfig.modelName,
      modelProvider: modelConfig.provider,
      modelMultiplier: selectedPlatformSnapshot ? selectedPlatformSnapshot.multiplierBps / 100 : null,
      modelConfigVersion: selectedPlatformSnapshot?.configVersion || null,
      reportLanguage: actualReportLanguage,
      reportTone: actualReportTone,
      reasoningDepth: actualReasoningDepth,
      outputTokenBudget,
      tokenBudgetApplied: llmResult.usedTokenBudget,
      requestTimeoutMs: getAnalysisTimeoutMs(process.env.GUANYU_LLM_TIMEOUT_MS),
      sourceCleanupApplied: sourceCleanup.applied,
      sourceCleanupRemovedLines: sourceCleanup.removedLineCount,
      sourceCleanupRemovedFragments: sourceCleanup.removedFragmentCount,
      sourceCleanupRetainedRatio: sourceCleanup.retainedRatio,
    };

    const scores = normalizedResult.scores;
    const newsSummaryText = normalizedResult.newsSummary || '当前材料不足，无法形成可靠摘要。';
    const normalizedPublishedAt = normalizedResult.meta?.publishedAt || '';
    const normalizedPublishedAtConfidence = normalizedResult.meta?.publishedAtConfidence || 'unknown';

    const pushMaterial = sourceContentIsWeb && isNewsPushRef(body.pushRef)
      ? await (await import('./news-push')).readNewsPushForAudit(body.pushRef, String(sourceUrl), content)
      : null;
    if (pushMaterial?.suppliedContent) normalizedResult.meta.agentSuppliedContent = true;

    const committed = await commitUsageWithResult(usagePlan, async (tx, pointTransaction) => {
      const dbRecord = await tx.audit.create({
        data: {
          userId,
          sourceJobId: internalJobId || null,
          title: title || '未命名新闻标题',
          source: source || '未知来源',
          publishedAt: normalizedPublishedAt,
          publishedAtSource: 'ai_assessed',
          publishedAtConfidence: normalizedPublishedAtConfidence,
          reportType: normalizedResult.reportType,
          readingValue: normalizedResult.readingValue,
          originalContent: sourceCleanup.content,
          focus: focus || '',
          analysisMode: actualAnalysisMode,
          reportLanguage: actualReportLanguage,
          reasoningDepth: actualReasoningDepth,
          modelName: modelConfig.modelName,
          platformModelConfigIdSnapshot: selectedPlatformSnapshot?.configId,
          modelDisplayNameSnapshot: selectedPlatformSnapshot?.displayName || modelConfig.modelName,
          modelProviderSnapshot: modelConfig.provider,
          modelSearchModeSnapshot: usagePlan.source === 'platform' ? configuredSearchMode : 'custom',
          modelMultiplierBpsSnapshot: selectedPlatformSnapshot?.multiplierBps,
          modelConfigVersionSnapshot: selectedPlatformSnapshot?.configVersion,
          modelCreditCostCents: usagePlan.costCents,
          newsSummary: newsSummaryText,
          auditResultJson: JSON.stringify(normalizedResult),
          credibilityScore: scores.credibility,
          informationCompletenessScore: scores.informationCompleteness,
          narrativeBiasScore: scores.narrativeBias,
          evidenceStrengthScore: scores.evidenceStrength,
          speculationRiskScore: scores.speculationRisk,
          isPublic: actualIsPublic,
          viewCount: 0,
          heatScore: 0,
        },
      });
      if (pushMaterial?.jpeg) {
        await tx.auditImage.create({ data: {
          auditId: dbRecord.id,
          jpeg: pushMaterial.jpeg,
          digest: createHash('sha256').update(pushMaterial.jpeg).digest('hex'),
          retryAfter: new Date(0),
        } });
      }
      if (pointTransaction) {
        await tx.pointTransaction.update({ where: { id: pointTransaction.id }, data: { auditId: dbRecord.id } });
      }
      await executionContext.completeAudit?.(tx, dbRecord.id);
      return dbRecord;
    });
    const dbRecord = committed.result;
    if (sourceContentIsWeb && !pushMaterial?.suppliedContent && !pushMaterial?.jpeg) {
      try {
        after(async () => {
          try {
            const { ensureAuditImage } = await import('./audit-image');
            await ensureAuditImage(dbRecord);
          } catch { /* The reader can try again. */ }
        });
      } catch {
        // Standalone workers and scripts have no Next request scope.
        // The first reader request can still save the image.
      }
    }
    await recordModelUsage({
      userId,
      auditId: dbRecord.id,
      jobId: internalJobId || null,
      operation: 'analysis',
      status: 'success',
      source: usagePlan.source,
      snapshot: selectedPlatformSnapshot,
      creditCostCents: usagePlan.costCents,
      usage: totalRuntimeUsage,
      platformSearchRequests: platformSearchRequestCount,
      externalSearchCounts,
      durationMs: Date.now() - startedAt,
    }).catch((error) => console.error('Record model usage failed:', error));
    usageReservation = null;
    failureRecorder = null;
    if (actualIsPublic) {
      // 新公开审视应尽快出现在热门榜，主动失效热榜缓存
      after(() => cacheDelByPrefix(CACHE_KEYS.hotAuditsPrefix));
    }

    return NextResponse.json({
      auditId: dbRecord.id,
      result: normalizedResult,
    });
  } catch (error: any) {
    await failureRecorder?.('analysis_persistence_or_runtime_failure').catch(() => {});
    await releaseReservation();
    console.error('Route analyze error', { code: 'internal_analyze', message: error instanceof Error ? error.message.slice(0, 500) : 'unknown' });
    const clientError = toClientError(error);
    return NextResponse.json({ error: clientError.message, code: clientError.code }, { status: clientError.status });
  }
}

export async function analyzeForUser(params: {
  userId: string;
  input: any;
  executionContext?: AnalyzeExecutionContext;
}) {
  const response = await handleAnalyze(
    params.userId,
    params.input,
    params.executionContext || {},
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new AppError(data.code || 'ANALYSIS_FAILED', data.error || `审视生成失败 (${response.status})`, response.status);
  }
  return data as { auditId: string; result: AnalysisResult };
}
