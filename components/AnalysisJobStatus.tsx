'use client';

import { Button, ButtonLink, Panel } from '@/components/ui/controls';
import { getAnalysisJobElapsedSeconds } from '@/lib/analysis-job-client-core.mjs';
import { getWorkspaceCopy } from '@/lib/workspace-copy';
import { useEffect, useRef, useState } from 'react';
import { useUiLanguage } from './LanguageProvider';

export type AnalysisProgress = { createdAt?: string } & (
  | { phase: 'submitting' | 'checking' | 'pending' | 'running' | 'unavailable' | 'paused' | 'sign-in' | 'not-found' }
  | { phase: 'completed'; auditId: string }
  | { phase: 'failed'; error?: string }
);

export default function AnalysisJobStatus({ progress, title, onResume, onResubmit }: {
  progress: AnalysisProgress;
  title?: string;
  onResume: () => void;
  onResubmit?: () => void;
}) {
  const { language, t } = useUiLanguage();
  const { phase, createdAt } = progress;
  const copy = getWorkspaceCopy(language);
  const heading = useRef<HTMLHeadingElement>(null);
  const [now, setNow] = useState(Date.now);
  const showingElapsed = !!createdAt && (phase === 'pending' || phase === 'running');

  useEffect(() => {
    if (!showingElapsed) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [showingElapsed]);

  const busy = phase === 'submitting' || phase === 'checking' || phase === 'pending' || phase === 'running';
  const failed = phase === 'failed' || phase === 'not-found';
  const elapsed = showingElapsed ? getAnalysisJobElapsedSeconds(createdAt, now) : null;
  const note = phase === 'pending' || phase === 'running' ? copy.pendingNote
    : phase === 'unavailable' || phase === 'paused' ? t('analysisJob.resumeNote')
    : progress.phase === 'failed' ? progress.error : null;

  function focusStatus() {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: 'nearest' });
  }

  return <Panel className="space-y-3" aria-labelledby="analysis-job-heading">
    <div role="status">
      <h2 ref={heading} id="analysis-job-heading" tabIndex={-1}
        className={`ui-panel-title flex scroll-mt-24 items-center gap-3 ${failed ? 'text-[var(--color-danger)]' : ''}`}>
        {busy && <span className="analysis-job-indicator" aria-hidden="true">
          {phase === 'running' ? <span className="analysis-job-note">
            <span className="analysis-job-note-line" />
            <span className="analysis-job-note-line" />
            <span className="analysis-job-note-line" />
          </span> : <span className="motion-loading-dot h-2.5 w-2.5 rounded-full bg-[var(--color-primary)]" />}
        </span>}
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {phase === 'running' ? copy.pending : t(`analysisJob.${phase}`)}
        </span>
      </h2>
    </div>
    {title && <p className="text-sm font-semibold [overflow-wrap:anywhere]">{title}</p>}
    {note && <p role={phase === 'failed' ? 'alert' : undefined}
      className="text-sm leading-relaxed text-[var(--color-text-muted)] [overflow-wrap:anywhere]">{note}</p>}
    {elapsed !== null && <p className="text-xs text-[var(--color-text-muted)]">
      {t('analysisJob.elapsed', undefined, { duration: new Intl.NumberFormat(language, { style: 'unit', unit: 'second' }).format(elapsed) })}
    </p>}
    {(phase === 'unavailable' || phase === 'paused') && <Button onClick={() => {
      focusStatus();
      onResume();
    }}>{t('analysisJob.resume')}</Button>}
    {phase === 'sign-in' && <ButtonLink href="/login?callbackUrl=/">{t('analysisJob.signIn')}</ButtonLink>}
    {progress.phase === 'completed' && <ButtonLink href={`/audits/${progress.auditId}`}>{t('analysisJob.openReport')}</ButtonLink>}
    {phase === 'failed' && onResubmit && <Button onClick={() => {
      focusStatus();
      onResubmit();
    }}>{t('analysisJob.resubmit')}</Button>}
  </Panel>;
}
