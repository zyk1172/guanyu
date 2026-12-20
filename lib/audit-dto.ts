import { normalizeReaderArticle } from './report-reading';
import { filterSavedOnlineSources } from './report-source-relevance';

const PRIVATE_SOURCE_FIELDS = new Set(['originalQuote', 'original_quote', 'sourceUrl', 'source_url']);

function publicReportJson(audit: any) {
  try {
    const parsed = JSON.parse(audit.auditResultJson);
    const report = parsed && typeof parsed === 'object' ? filterSavedOnlineSources(parsed, audit) : parsed;
    if (!audit.isSourcePublic && report?.readerArticle) {
      report.readerArticle = normalizeReaderArticle(report.readerArticle, report, audit.originalContent ?? '');
    }
    return JSON.stringify(report, (key, value) => key === 'relatedCoverage' || (!audit.isSourcePublic && PRIVATE_SOURCE_FIELDS.has(key)) ? undefined : value);
  } catch { return 'null'; }
}

function privateReportJson(audit: any) {
  try {
    const report = JSON.parse(audit.auditResultJson);
    return report && typeof report === 'object' ? JSON.stringify(filterSavedOnlineSources(report, audit)) : audit.auditResultJson;
  } catch { return audit.auditResultJson; }
}

export function publicAuditDto(audit: any) {
  return {
    id: audit.id,
    title: audit.title,
    source: audit.source,
    publishedAt: audit.publishedAt,
    publishedAtSource: audit.publishedAtSource,
    publishedAtConfidence: audit.publishedAtConfidence,
    reportType: audit.reportType,
    readingValue: audit.readingValue,
    analysisMode: audit.analysisMode,
    reportLanguage: audit.reportLanguage,
    reasoningDepth: audit.reasoningDepth,
    modelName: audit.modelName,
    modelDisplayNameSnapshot: audit.modelDisplayNameSnapshot,
    newsSummary: audit.newsSummary,
    originalContent: audit.isSourcePublic ? audit.originalContent : undefined,
    auditResultJson: publicReportJson(audit),
    credibilityScore: audit.credibilityScore,
    informationCompletenessScore: audit.informationCompletenessScore,
    narrativeBiasScore: audit.narrativeBiasScore,
    evidenceStrengthScore: audit.evidenceStrengthScore,
    speculationRiskScore: audit.speculationRiskScore,
    isPublic: audit.isPublic,
    indexable: audit.indexable,
    isSourcePublic: audit.isSourcePublic,
    viewCount: audit.viewCount,
    heatScore: audit.heatScore,
    reportVersion: audit.reportVersion,
    createdAt: audit.createdAt,
    updatedAt: audit.updatedAt,
    ...(audit.isCompletionPublic ? {
      completionMarkdown: audit.completionMarkdown,
      completionGeneratedAt: audit.completionGeneratedAt,
    } : {}),
  };
}

export function ownerAuditDto(audit: any) {
  return {
    ...publicAuditDto(audit),
    originalContent: audit.originalContent,
    auditResultJson: privateReportJson(audit),
    focus: audit.focus,
    completionMarkdown: audit.completionMarkdown,
    completionGeneratedAt: audit.completionGeneratedAt,
    isCompletionPublic: audit.isCompletionPublic,
  };
}

export function adminAuditDto(audit: any) {
  return { ...audit, auditResultJson: privateReportJson(audit) };
}

export function auditDtoForAccess(audit: any, canManage: boolean, isSuperAdmin: boolean) {
  if (isSuperAdmin) return adminAuditDto(audit);
  if (canManage) return ownerAuditDto(audit);
  return publicAuditDto(audit);
}
