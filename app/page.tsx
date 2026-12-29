'use client';

import { offerCreditRecharge } from '../components/CreditRechargeGuide';
import type { AnalysisQuote } from '@/lib/analysis-quote';
import HomeReportLists from '@/components/HomeReportLists';
import SiteFooter from '@/components/SiteFooter';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import AnalysisForm from '../components/AnalysisForm';
import ErrorMessage from '../components/ErrorMessage';
import Header from '../components/Header';
import { useUiLanguage } from '../components/LanguageProvider';
import AnalysisJobStatus, { type AnalysisProgress } from '../components/AnalysisJobStatus';
import {
  ACTIVE_ANALYSIS_JOB_STORAGE_KEY,
  ANALYSIS_JOB_MAX_STATUS_FAILURES,
  ANALYSIS_JOB_POLLING_ATTEMPTS,
  ANALYSIS_JOB_STATUS_TIMEOUT_MS,
  getAnalysisJobPollingDelay,
  getAnalysisJobResolution,
  normalizeActiveAnalysisJobId,
} from '../lib/analysis-job-client-core.mjs';
import { AnalysisMode, ReportLanguage } from '../lib/types';

interface AuditSubmitData {
  title: string;
  source: string;
  content: string;
  focus: string;
  mode: AnalysisMode;
  reportLanguage: ReportLanguage;
  sourceUrl?: string;
  pushRef?: string;
  quote: AnalysisQuote;
}

function waitForPoll(delay: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, delay);
    signal.addEventListener('abort', finish, { once: true });
  });
}

export default function Home() {
  const router = useRouter();
  const { language, t } = useUiLanguage();
  const [progress, setProgress] = useState<AnalysisProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastSubmittedData, setLastSubmittedData] = useState<AuditSubmitData | null>(null);
  const [quoteRefresh, setQuoteRefresh] = useState(0);
  const activeJobId = useRef<string | null>(null);
  const submitting = useRef(false);
  const pendingSubmission = useRef<{ input: AuditSubmitData; requestId: string } | null>(null);
  const activePoll = useRef<AbortController | null>(null);
  const pageIsMountedRef = useRef(true);
  const errorPanel = useRef<HTMLDivElement>(null);
  const progressPanel = useRef<HTMLDivElement>(null);
  const showProgress = progress !== null;
  const isLoading = showProgress && !['completed', 'failed', 'not-found'].includes(progress.phase);
  useEffect(() => {
    if (showProgress) progressPanel.current?.scrollIntoView({
      block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }, [showProgress]);
  useEffect(() => {
    if (!error) return;
    errorPanel.current?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }, [error]);

  const pollAnalysisJob = useCallback(async (jobId: string, initialPhase: 'checking' | 'pending' | 'running' = 'checking') => {
    if (!pageIsMountedRef.current || activePoll.current) return;
    const controller = new AbortController();
    activePoll.current = controller;
    activeJobId.current = jobId;
    const show = (next: AnalysisProgress) => setProgress(previous => ({
      ...next, createdAt: next.createdAt ?? previous?.createdAt,
    }));
    const clear = () => {
      activeJobId.current = null;
      try {
        if (sessionStorage.getItem(ACTIVE_ANALYSIS_JOB_STORAGE_KEY) === jobId) {
          sessionStorage.removeItem(ACTIVE_ANALYSIS_JOB_STORAGE_KEY);
        }
      } catch { /* In-memory tracking still works. */ }
    };
    show({ phase: initialPhase });

    let statusFailures = 0;
    try {
      for (let attempt = 0; attempt < ANALYSIS_JOB_POLLING_ATTEMPTS; attempt += 1) {
        if (attempt > 0) await waitForPoll(getAnalysisJobPollingDelay(attempt - 1), controller.signal);
        if (controller.signal.aborted) return;
        const statusResponse = await fetch(`/api/analyze/jobs/${jobId}`, {
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(ANALYSIS_JOB_STATUS_TIMEOUT_MS)]),
        }).catch(() => null);
        if (controller.signal.aborted) return;
        if (statusResponse?.status === 401) {
          show({ phase: 'sign-in' });
          return;
        }
        if (statusResponse?.status === 404) {
          clear();
          show({ phase: 'not-found' });
          return;
        }

        const statusData = statusResponse?.ok ? await statusResponse.json().catch(() => null) : null;
        if (controller.signal.aborted) return;
        const resolution = getAnalysisJobResolution(statusData);
        if (resolution.kind === 'unavailable') {
          statusFailures += 1;
          if (statusFailures >= ANALYSIS_JOB_MAX_STATUS_FAILURES) break;
          show({ phase: 'checking' });
          continue;
        }

        statusFailures = 0;
        const createdAt = typeof statusData?.createdAt === 'string' ? statusData.createdAt : undefined;
        if (resolution.kind === 'pending' || resolution.kind === 'running') {
          show({ phase: resolution.kind, createdAt });
        } else if (resolution.kind === 'completed') {
          clear();
          show({ phase: 'completed', auditId: resolution.auditId, createdAt });
          router.push(`/audits/${resolution.auditId}`);
          return;
        } else if (resolution.kind === 'failed') {
          clear();
          show({ phase: 'failed', error: resolution.error, createdAt });
          return;
        }
      }
      show({ phase: statusFailures ? 'unavailable' : 'paused' });
    } finally {
      if (activePoll.current === controller) activePoll.current = null;
    }
  }, [router]);

  useEffect(() => {
    pageIsMountedRef.current = true;
    let mounted = true;
    const resume = () => {
      if (!mounted || document.visibilityState !== 'visible' || submitting.current) return;
      let jobId = activeJobId.current;
      if (!jobId) {
        try { jobId = normalizeActiveAnalysisJobId(sessionStorage.getItem(ACTIVE_ANALYSIS_JOB_STORAGE_KEY)); }
        catch { /* Session storage may be unavailable. */ }
      }
      if (jobId) void pollAnalysisJob(jobId);
    };

    queueMicrotask(resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      mounted = false;
      pageIsMountedRef.current = false;
      activePoll.current?.abort();
      activePoll.current = null;
      document.removeEventListener('visibilitychange', resume);
    };
  }, [pollAnalysisJob]);

  const handleAnalyze = async (data: AuditSubmitData) => {
    if (submitting.current || activeJobId.current) return;
    submitting.current = true;
    setProgress({ phase: 'submitting' });
    setError(null);
    setLastSubmittedData(data);
    if (pendingSubmission.current?.input !== data) pendingSubmission.current = { input: data, requestId: crypto.randomUUID() };

    try {
      const response = await fetch('/api/analyze/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...data, clientRequestId: pendingSubmission.current.requestId }),
        signal: AbortSignal.timeout(20_000),
      });

      const resData = await response.json().catch(() => null);

      if (!response.ok) {
        if (!pageIsMountedRef.current) return;
        if (response.status === 402) offerCreditRecharge();
        if (response.status < 500) pendingSubmission.current = null;
        if (resData?.code === 'ANALYSIS_QUOTE_CHANGED') {
          setProgress(null);
          setLastSubmittedData(null);
          setQuoteRefresh(previous => previous + 1);
          setError(language.startsWith('zh') ? '分析价格或模型已变更，请在分析表单中确认最新报价后再提交。' : 'The price or model has changed. Confirm the updated quote before submitting.');
          return;
        }
        throw new Error(resData?.error || t('error.default'));
      }

      const jobId = normalizeActiveAnalysisJobId(resData?.jobId);
      if (!jobId) throw new Error(t('analysisJob.submitUnknown'));
      pendingSubmission.current = null;
      try { sessionStorage.setItem(ACTIVE_ANALYSIS_JOB_STORAGE_KEY, jobId); }
      catch { /* Keep tracking in this page even if storage is disabled. */ }
      const initialPhase = resData.status === 'pending' || resData.status === 'running' ? resData.status : 'checking';
      void pollAnalysisJob(jobId, initialPhase);
    } catch (err) {
      if (!pageIsMountedRef.current) return;
      setProgress(null);
      setError(err instanceof TypeError || err instanceof DOMException
        ? t('analysisJob.submitUnknown')
        : err instanceof Error ? err.message : t('error.default'));
    } finally {
      submitting.current = false;
    }
  };

  const handleResume = () => {
    if (activeJobId.current) void pollAnalysisJob(activeJobId.current);
  };
  const handleResubmit = lastSubmittedData ? () => void handleAnalyze(lastSubmittedData) : undefined;

  return (
    <main className="workspace-page">
      <Header />
      <div id="main-content" tabIndex={-1} className="workspace-container">
        <div className="space-y-5">
            <AnalysisForm onSubmit={handleAnalyze} isLoading={isLoading} quoteRefresh={quoteRefresh} />
            {progress && <div ref={progressPanel} className="scroll-mt-24">
              <AnalysisJobStatus progress={progress} title={lastSubmittedData?.title} onResume={handleResume} onResubmit={handleResubmit} />
            </div>}
            {error && <div ref={errorPanel} className="scroll-mt-24"><ErrorMessage message={error} onRetry={handleResubmit} /></div>}
        </div>
        <HomeReportLists />
      </div>
      <SiteFooter />
    </main>
  );
}
