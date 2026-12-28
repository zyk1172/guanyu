'use client';

import type { AnalysisQuote } from '@/lib/analysis-quote';
import { Button, ButtonLink, Input, Textarea } from '@/components/ui/controls';
import Dialog from '@/components/ui/Dialog';
import { ANALYSIS_DRAFT_KEY, decodeAnalysisDraft, encodeAnalysisDraft } from '@/lib/analysis-draft';
import { NEWS_SEARCH_DRAFT_KEY, decodeNewsSearchDraft, encodeNewsSearchDraft } from '@/lib/news-search-core';
import type { NewsArticle } from '@/lib/news-search-types';
import { getWorkspaceCopy } from '@/lib/workspace-copy';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { ChevronDown } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { AnalysisMode, ReportLanguage, normalizeReportLanguage } from '../lib/types';
import { useUiLanguage } from './LanguageProvider';
import NewsSearch from './NewsSearch';
import { offerCreditRecharge } from './CreditRechargeGuide';
import TaskBudget from './TaskBudget';

interface AnalysisFormProps {
  onSubmit: (data: {
    title: string;
    source: string;
    content: string;
    focus: string;
    mode: AnalysisMode;
    reportLanguage: ReportLanguage;
    sourceUrl?: string;
    pushRef?: string;
    quote: AnalysisQuote;
  }) => Promise<void> | void;
  isLoading: boolean;
  quoteRefresh?: number;
  articleUrl?: { url: string; selectedAt: number };
}

type ParseFailure = { code: string; message: string; article?: NewsArticle; confirmedQuote?: AnalysisQuote };

function explainParseFailure(code: string) {
  switch (code) {
    case 'INVALID_INPUT':
    case 'INVALID_URL':
      return { reasonKey: 'parse.invalidUrlReason', explanationKey: 'parse.invalidUrlExplanation' };
    case 'URL_PRIVATE_ADDRESS':
      return { reasonKey: 'parse.securityReason', explanationKey: 'parse.securityExplanation' };
    case 'UPSTREAM_RATE_LIMITED':
    case 'UPSTREAM_FORBIDDEN':
      return { reasonKey: 'parse.accessReason', explanationKey: 'parse.accessExplanation' };
    case 'UPSTREAM_NOT_FOUND':
      return { reasonKey: 'parse.notFoundReason', explanationKey: 'parse.notFoundExplanation' };
    case 'UPSTREAM_TIMEOUT':
      return { reasonKey: 'parse.timeoutReason', explanationKey: 'parse.timeoutExplanation' };
    case 'NETWORK_ERROR':
      return { reasonKey: 'parse.networkReason', explanationKey: 'parse.networkExplanation' };
    case 'UPSTREAM_ERROR':
      return { reasonKey: 'parse.serverReason', explanationKey: 'parse.serverExplanation' };
    case 'ARTICLE_EXTRACTION_FAILED':
    case 'ARTICLE_BODY_MISSING':
      return { reasonKey: 'parse.noContentReason', explanationKey: 'parse.noContentExplanation' };
    case 'ARTICLE_ACCESS_BLOCKED':
      return { reasonKey: 'parse.accessReason', explanationKey: 'parse.accessExplanation' };
    case 'NOT_NEWS_ARTICLE':
      return { reasonKey: 'parse.notArticleReason', explanationKey: 'parse.notArticleExplanation' };
    default:
      return { reasonKey: 'parse.genericReason', explanationKey: 'parse.genericExplanation' };
  }
}

export default function AnalysisForm({ onSubmit, isLoading, quoteRefresh = 0, articleUrl }: AnalysisFormProps) {
  const { status } = useSession();
  const router = useRouter();
  const { language, t } = useUiLanguage();
  const c = getWorkspaceCopy(language);
  const [manualOpen,setManualOpen]=useState(false);
  const [inputMode, setInputMode] = useState<'text' | 'url'>('text');
  const [draftNotice, setDraftNotice] = useState<'restored' | 'storageError' | null>(null);
  const [title, setTitle] = useState('');
  const [source, setSource] = useState('');
  const [content, setContent] = useState('');
  const [focus, setFocus] = useState('');
  const reportLanguage = normalizeReportLanguage(language);
  const mode: AnalysisMode = 'deep';
  const [urlInput, setUrlInput] = useState('');
  const [parsedSourceUrl, setParsedSourceUrl] = useState('');
  const [parsedPushRef, setParsedPushRef] = useState<string>();
  const [selectedNews, setSelectedNews] = useState<NewsArticle | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [parseFailure, setParseFailure] = useState<ParseFailure | null>(null);
  const [relatedSearch, setRelatedSearch] = useState<{ title: string } | null>(null);
  const [parseTrigger, setParseTrigger] = useState<HTMLElement | null>(null);
  const [canAnalyze, setCanAnalyze] = useState(false);
  const [shortage, setShortage] = useState(false);
  const [analysisQuote, setAnalysisQuote] = useState<AnalysisQuote | null>(null);
  const parseController = useRef<AbortController | null>(null);
  const parseNumber = useRef(0);
  const contentRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    try {
      const draft = decodeAnalysisDraft(window.sessionStorage.getItem(ANALYSIS_DRAFT_KEY));
      if (draft) {
        setTitle(draft.title); setSource(draft.source); setContent(draft.content); setFocus(draft.focus);
        setUrlInput(draft.urlInput); setParsedSourceUrl(draft.parsedSourceUrl); setInputMode(draft.inputMode);
        const pending=decodeNewsSearchDraft(sessionStorage.getItem(NEWS_SEARCH_DRAFT_KEY))?.pending;
        setDraftNotice('restored');setManualOpen(pending?.provider!=='rss');
      }
      window.sessionStorage.removeItem(ANALYSIS_DRAFT_KEY);
    } catch { /* Storage restrictions must not prevent manual entry. */ }
  }, []);

  useEffect(() => {
    if (!articleUrl) return;
    setManualOpen(true);setUrlInput(articleUrl.url); setInputMode('url'); setSelectedNews(null); setParseFailure(null);
  }, [articleUrl]);

  useEffect(() => {
    if (!quoteRefresh) return;
    setManualOpen(true);
    setAnalysisQuote(null);
    setCanAnalyze(false);
  }, [quoteRefresh]);

  const signInWithDraft = () => {
    try {
      window.sessionStorage.setItem(ANALYSIS_DRAFT_KEY, encodeAnalysisDraft({ title, source, content, focus, urlInput, parsedSourceUrl, inputMode: inputMode === 'url' ? 'url' : 'text' }));
      // A manual login must not resume an earlier one-click RSS selection.
      const newsDraft=decodeNewsSearchDraft(sessionStorage.getItem(NEWS_SEARCH_DRAFT_KEY));
      if(newsDraft?.pending)sessionStorage.setItem(NEWS_SEARCH_DRAFT_KEY,encodeNewsSearchDraft({...newsDraft,pending:null}));
      router.push('/login?callbackUrl=/');
    } catch { setDraftNotice('storageError'); }
  };

  const handleParseUrl = async (selectedUrl?: string, selectedArticle?: NewsArticle, confirmedQuote?: AnalysisQuote) => {
    const trimmed = (selectedUrl ?? urlInput).trim();
    if (!trimmed) return;
    if (!parseFailure) setParseTrigger(document.activeElement instanceof HTMLElement ? document.activeElement : null);

    try { new URL(trimmed); } catch {
      setParseFailure({ code: 'INVALID_URL', message: 'URL 格式无效' });
      return;
    }

    if (status !== 'authenticated') { signInWithDraft(); return; }
    parseController.current?.abort();
    const controller = new AbortController();
    parseController.current = controller;
    const current = ++parseNumber.current;
    setIsParsing(true);
    setParseFailure(null);

    try {
      const res = await fetch('/api/parse-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: trimmed, pushRef: selectedArticle?.pushRef }),
        signal: controller.signal,
      });

      const data = await res.json();
      if (current !== parseNumber.current) return;

      if (!res.ok) {
        setSelectedNews(null);
        setParseFailure({ code: String(data.code || 'PARSE_FAILED'), message: data.error || '解析失败', article: selectedArticle, confirmedQuote });
        return;
      }

      if (typeof data.content !== 'string' || data.content.trim().length < 50) {
        setParseFailure({ code: 'ARTICLE_BODY_MISSING', message: '', article: selectedArticle, confirmedQuote });
        return;
      }

      const parsedUrl = String(data.url || trimmed);
      const parsedTitle = selectedArticle?.provider === 'rss' ? selectedArticle.title : data.title || selectedArticle?.title || '';
      const parsedSource = data.source || selectedArticle?.source || '';
      if (parsedTitle) setTitle(parsedTitle);
      if (parsedSource) setSource(parsedSource);
      setContent(data.content);
      const pushRef = typeof data.pushRef === 'string' ? data.pushRef : undefined;
      setParsedSourceUrl(parsedUrl);
      setParsedPushRef(pushRef);
      if (selectedArticle?.provider === 'rss') {
        if (confirmedQuote) {
          await onSubmit({ title: parsedTitle, source: parsedSource, content: data.content, focus, mode, reportLanguage, sourceUrl: parsedUrl, pushRef, quote: confirmedQuote });
        } else {
          setManualOpen(true);
        }
      }
      if (!selectedUrl) requestAnimationFrame(() => contentRef.current?.focus());
    } catch {
      if (controller.signal.aborted || current !== parseNumber.current) return;
      setSelectedNews(null);
      setParseFailure({ code: 'NETWORK_ERROR', message: '网络错误，请重试', article: selectedArticle, confirmedQuote });
    } finally {
      if (current === parseNumber.current) { setIsParsing(false); parseController.current = null; }
    }
  };

  useEffect(() => () => { parseController.current?.abort(); }, []);

  const handleNewsSelect = async (article: NewsArticle, confirmedQuote?: AnalysisQuote) => {
    if (status === 'authenticated' && shortage) { offerCreditRecharge(); return; }
    if (isLoading || parseController.current) return;
    const needsConfirmation = article.provider !== 'rss' || !confirmedQuote;
    if (needsConfirmation && status === 'authenticated') setManualOpen(true);
    setSelectedNews(article);
    setUrlInput(article.url); setInputMode('url'); setParseFailure(null);
    if (needsConfirmation && status === 'authenticated') requestAnimationFrame(()=>document.getElementById('analysis')?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' }));
    if (status !== 'authenticated') {
      try {
        sessionStorage.setItem(ANALYSIS_DRAFT_KEY, encodeAnalysisDraft({ title, source, content, focus, urlInput: article.url, parsedSourceUrl, inputMode: 'url' }));
        router.push('/login?callbackUrl=/');
      } catch { setDraftNotice('storageError'); }
      return;
    }
    await handleParseUrl(article.url, article, confirmedQuote);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleParseUrl();
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim() || content.trim().length < 50) return;
    if (status !== 'authenticated') { signInWithDraft(); return; }
    if (shortage) { offerCreditRecharge(); return; }
    if (!analysisQuote || !canAnalyze) return;
    try { window.sessionStorage.removeItem(ANALYSIS_DRAFT_KEY); } catch {}
    onSubmit({ title, source, content, focus, mode, reportLanguage, quote: analysisQuote, ...(parsedSourceUrl ? { sourceUrl: parsedSourceUrl, pushRef: parsedPushRef } : {}) });
  };

  const isFormValid = content.trim().length >= 50;
  const parseFailureInfo = parseFailure ? explainParseFailure(parseFailure.code) : null;
  const parseFailureDescription = parseFailure?.code === 'RATE_LIMITED'
    ? (language.startsWith('zh') ? '已达到每 5 分钟读取 10 次正文的上限，请稍后重试。' : 'Article reading is limited to 10 attempts per 5 minutes. Try again shortly.')
    : parseFailureInfo && `${t('parse.reasonLabel', undefined, { reason: t(parseFailureInfo.reasonKey) })} ${t(parseFailureInfo.explanationKey)}`;

  const focusManualContent = () => {
    const article = parseFailure?.article;
    if (article && !content.trim()) {
      setTitle(article.title);
      setSource(article.source);
      setParsedSourceUrl('');
    }
    setParseFailure(null);
    setManualOpen(true);
    requestAnimationFrame(() => {
      setInputMode('text');
      contentRef.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'center' });
      contentRef.current?.focus();
    });
  };

  return (
    <>
    {isParsing && selectedNews && !manualOpen && <p role="status" className="motion-feedback news-feed-notice">
      {language.startsWith('zh') ? '正在读取新闻正文…' : 'Reading article text…'}
    </p>}
    <NewsSearch relatedSearch={relatedSearch} onSelect={handleNewsSelect} busy={isLoading||isParsing} canAnalyze={canAnalyze || shortage} analysisQuote={analysisQuote} onOpenManual={()=>{setManualOpen(true);requestAnimationFrame(()=>{contentRef.current?.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});contentRef.current?.focus({preventScroll:true})})}}/>
    <details id="analysis" className="news-analysis-disclosure scroll-mt-24" open={manualOpen} onToggle={event=>setManualOpen(event.currentTarget.open)}><summary>{language.startsWith('zh')?'分析一篇报道':'Analyze an article'}<ChevronDown size={18} strokeWidth={1.75} aria-hidden="true"/></summary>
    <div className="news-analysis-panel">
      {draftNotice && <p role="status" className="mb-4 rounded-lg bg-[var(--color-primary-soft)] p-3 text-sm">{c[draftNotice]}</p>}
      <form onSubmit={handleSubmit} className="space-y-4">
        {selectedNews && <div className="rounded-lg bg-[var(--color-surface-muted)] p-4"><p className="text-xs text-[var(--color-text-muted)]">{isLoading ? (language.startsWith('zh') ? '正在分析所选报道…' : 'Analyzing the selected article…') : isParsing ? (language.startsWith('zh') ? '正在读取报道正文…' : 'Reading article text…') : (language.startsWith('zh') ? '已选报道' : 'Selected article')}</p><h3 className="mt-1 break-words text-base font-semibold">{selectedNews.title}</h3><p className="mt-1 text-xs text-[var(--color-text-muted)]">{selectedNews.source}</p></div>}
        <div className="space-y-2">
          <label htmlFor="article-url" className="ui-label ui-field-label">{language.startsWith('zh') ? '新闻链接（可选）' : 'Article link (optional)'}</label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input id="article-url" type="text" inputMode="url" disabled={isParsing || isLoading} value={urlInput} onChange={(e) => { setUrlInput(e.target.value); setInputMode('url'); setSelectedNews(null); setParseFailure(null); }} onKeyDown={handleKeyDown} placeholder="https://…" className="min-w-0 flex-1" />
            <Button variant="secondary" type="button" onClick={() => void handleParseUrl()} disabled={isLoading || isParsing || status === 'loading' || !urlInput.trim()} className="shrink-0">{isParsing ? t('form.parsing') : status === 'authenticated' ? c.read : c.loginRead}</Button>
          </div>
        </div>
        <div>
          <label htmlFor="content" className="ui-label ui-field-label">{t('form.contentLabel')}</label>
          <Textarea id="content" ref={contentRef} disabled={isParsing || isLoading} value={content} onChange={(e) => { setContent(e.target.value); setInputMode('text'); setParsedSourceUrl(''); }} rows={7} required minLength={50} maxLength={30000} placeholder={c.placeholder} aria-describedby="content-help" />
          <div id="content-help" className="mt-1 flex justify-between gap-3 text-xs text-[var(--color-text-muted)]"><span>{t('form.minimumLength')}</span><span>{t('form.characterCount', undefined, { count: content.length })}</span></div>
        </div>
        <details className="workspace-disclosure">
          <summary>{c.optional}</summary>
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div><label htmlFor="title" className="ui-label ui-field-label">{t('form.titleLabel')}</label><Input id="title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={500} placeholder={t('form.titlePlaceholder')} /></div>
              <div><label htmlFor="source" className="ui-label ui-field-label">{t('form.sourceLabel')}</label><Input id="source" value={source} onChange={(e) => setSource(e.target.value)} maxLength={500} placeholder={t('form.sourcePlaceholder')} /></div>
            </div>
            <div><label htmlFor="focus" className="ui-label ui-field-label">{t('form.focusLabel')}</label><Input id="focus" value={focus} onChange={(e) => setFocus(e.target.value)} maxLength={2000} placeholder={t('form.focusPlaceholder')} /></div>
          </div>
        </details>
        <TaskBudget compact refresh={quoteRefresh} onAvailabilityChange={setCanAnalyze} onShortageChange={setShortage} onAnalysisQuoteChange={setAnalysisQuote} />
        <Button variant="primary" type="submit" disabled={isLoading || isParsing || status === 'loading' || !isFormValid || (status === 'authenticated' && (!canAnalyze || !analysisQuote) && !shortage)} className="w-full">{isLoading ? t('form.analyzing') : status === 'authenticated' ? t('form.start') : c.continue}</Button>
      </form>

    </div>
    </details>
      {parseFailure && parseFailureDescription && <Dialog open onClose={() => setParseFailure(null)} title={t('parse.modalTitle')} closeLabel={t('common.close')} role="alertdialog" returnFocus={parseTrigger} description={parseFailureDescription}>
        <p className="rounded-lg bg-[var(--color-surface-muted)] p-4 text-sm leading-relaxed text-[var(--color-text-muted)]">{t('parse.noReportNotice')} {t('parse.modalInstructions')}</p>
        {parseFailure.article && <div className="flex flex-wrap gap-2">
          <ButtonLink href={parseFailure.article.url} target="_blank" rel="noopener noreferrer">
            {language.startsWith('zh') ? '查看原文' : 'Open original'}
          </ButtonLink>
          <Button onClick={() => {
            if (!parseFailure.article) return;
            setRelatedSearch({ title: parseFailure.article.title });
            setParseFailure(null);
          }}>{language.startsWith('zh') ? '搜索同一事件' : 'Find coverage of this event'}</Button>
        </div>}
        <div className="ui-dialog-actions">
          <Button onClick={() => void handleParseUrl(parseFailure.article?.url, parseFailure.article, parseFailure.confirmedQuote)} disabled={isParsing}>{t('common.retry')}</Button>
          <Button variant="primary" onClick={focusManualContent}>{t('parse.manualPaste')}</Button>
        </div>
      </Dialog>}
    </>
  );
}
