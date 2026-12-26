'use client';

import { Eye, Globe, Lock } from 'lucide-react';
import AnalysisResultView from '@/components/AnalysisResult';
import Header from '@/components/Header';
import { useUiLanguage } from '@/components/LanguageProvider';
import ReanalyzeControl from '@/components/ReanalyzeControl';
import RelatedCoverage from '@/components/RelatedCoverage';
import { Button, ButtonLink, Panel } from '@/components/ui/controls';
import { buildReportReading } from '@/lib/report-reading';
import { getThinkingDepthLabel } from '@/lib/types';
import { useState, useSyncExternalStore } from 'react';

// Use a stable timezone during hydration, then display the reader's local time.
const subscribeToTimezone = () => () => {};
const browserTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const serverTimezone = () => 'UTC';

interface AuditDetailsClientProps {
  auditRecord: any;
  canManage: boolean;
  isAuthor: boolean;
  isOwner?: boolean;
}

export default function AuditDetailsClient({ auditRecord: initialAuditRecord, canManage, isAuthor, isOwner = false }: AuditDetailsClientProps) {
  const { language, t } = useUiLanguage();
  const [auditRecord, setAuditRecord] = useState(initialAuditRecord);
  const timeZone = useSyncExternalStore(subscribeToTimezone, browserTimezone, serverTimezone);
  const createdAtText = new Date(auditRecord.createdAt).toLocaleString(language, { timeZone, timeZoneName: 'short' });

  const getDepthLabel = (depth: string) => getThinkingDepthLabel(depth, language);
  const getModeLabel = (mode: string) => {
    switch (mode) {
      case 'quick': return language === 'en-US' ? 'Legacy quick analysis' : '历史快速分析';
      case 'deep': return language === 'en-US' ? 'Guanyu analysis' : '观隅分析';
      default: return mode;
    }
  };

  const togglePublic = async () => {
    try {
      const response = await fetch(`/api/audits/${auditRecord.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isPublic: !auditRecord.isPublic }),
      });
      if (response.ok) setAuditRecord({ ...auditRecord, isPublic: !auditRecord.isPublic });
    } catch (error) {
      console.error('更新公开状态失败:', error);
    }
  };

  let auditResultParsed = null;
  try {
    auditResultParsed = JSON.parse(auditRecord.auditResultJson);
  } catch (error) {
    console.error('反序列化审视结果 JSON 失败:', error);
  }

  const reading = auditResultParsed ? buildReportReading(auditResultParsed, {
    title: auditRecord.title,
    summary: auditRecord.newsSummary,
    originalContent: auditRecord.originalContent,
  }) : null;
  const sourceLine = [auditRecord.source, auditRecord.publishedAt]
    .filter(Boolean).join(' · ');

  return (
    <main className="workspace-page">
      <Header />
      <div id="main-content" tabIndex={-1} className="reading-container space-y-5">
        {auditResultParsed && reading ? (
          <div className="space-y-4 sm:space-y-5">
            <AnalysisResultView
              renderHeading={(grade, reason, actions) => (
                <div className="reading-heading audit-heading">
                  <div className="min-w-0 space-y-2">
                    <h1>{auditRecord.title}</h1>
                    <p className="audit-verdict"><strong>{grade}</strong> {reason}</p>
                    {sourceLine && <p className="audit-byline">{sourceLine}</p>}
                  </div>
                  <div className="audit-tools">
                    {isAuthor && <Button aria-pressed={auditRecord.isPublic} onClick={togglePublic}>
                      {auditRecord.isPublic ? <Globe /> : <Lock />}
                      {auditRecord.isPublic ? t('audit.public') : t('audit.private')}
                    </Button>}
                    <span className="ui-counter"><Eye aria-hidden="true" />{t('audit.views', undefined, { count: auditRecord.viewCount })}</span>
                    {actions}
                  </div>
                </div>
              )}
              relatedCoverage={isOwner ? <RelatedCoverage auditId={auditRecord.id} /> : undefined}
              result={auditResultParsed}
              reading={reading}
              reportActions={isAuthor ? <ReanalyzeControl auditId={auditRecord.id} /> : undefined}
              auditId={auditRecord.id}
              originalContent={auditRecord.originalContent}
              auditMeta={{
                title: auditRecord.title,
                source: auditRecord.source,
                publishedAt: auditRecord.publishedAt,
                publishedAtSource: auditRecord.publishedAtSource,
                publishedAtConfidence: auditRecord.publishedAtConfidence,
                modelName: auditRecord.modelName,
                reasoningDepth: getDepthLabel(auditRecord.reasoningDepth),
                analysisMode: getModeLabel(auditRecord.analysisMode),
                reportLanguage: auditRecord.reportLanguage,
                createdAt: createdAtText,
                viewCount: auditRecord.viewCount,
                isPublic: auditRecord.isPublic,
              }}
              canUpdateVerification={canManage}
           />
          </div>
        ) : (
          <Panel as="div" className="text-center text-xs text-[var(--color-text-subtle)] font-semibold">{language.startsWith('zh-') ? '报告暂时无法显示，请刷新重试。若问题持续，请重新分析原文。' : 'This report could not be displayed. Refresh the page or analyze the original article again.'}</Panel>
        )}

        <div className="flex flex-col justify-between gap-2 pt-2 sm:flex-row sm:items-center">
          <ButtonLink variant="secondary" href="/">← {t('audit.backHome')}</ButtonLink>
          {isAuthor && <ButtonLink variant="primary" href="/account/audits">{t('audit.manageRecords')}</ButtonLink>}
        </div>
      </div>
    </main>
  );
}
