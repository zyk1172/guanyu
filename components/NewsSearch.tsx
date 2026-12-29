'use client';

import type { AnalysisQuote } from '@/lib/analysis-quote';

import { Button, Input, Select } from '@/components/ui/controls';
import type { NewsSearchDraft } from '@/lib/news-search-core';
import { NEWS_SEARCH_DRAFT_KEY, decodeNewsSearchDraft, encodeNewsSearchDraft } from '@/lib/news-search-core';
import type { NewsArticle, NewsCapabilities, NewsPeriod, NewsProvider, NewsSearchResult } from '@/lib/news-search-types';
import { normalizeReportLanguage } from '@/lib/types';
import { ArrowUpRight, ClipboardPaste, LoaderCircle, Search } from 'lucide-react';
import { useSession } from 'next-auth/react';
import { useEffect, useRef, useState } from 'react';
import { useUiLanguage } from './LanguageProvider';
import Dialog from './ui/Dialog';
import HomeNewsFeed from './HomeNewsFeed';

export default function NewsSearch({ onSelect, busy, canAnalyze, analysisQuote, onOpenManual, relatedSearch }: { onSelect: (article: NewsArticle, confirmedQuote?: AnalysisQuote) => Promise<void> | void; busy: boolean; canAnalyze: boolean; analysisQuote: AnalysisQuote | null; onOpenManual: () => void; relatedSearch?: { title: string } | null }) {
  const { language } = useUiLanguage();
  const { status } = useSession();
  const text = (zh: string, en: string) => language.startsWith('zh') ? zh : en;
  const [query, setQuery] = useState('');
  const [provider, setProvider] = useState<NewsProvider>('free');
  const [period, setPeriod] = useState<NewsPeriod>('any');
  const [capabilities, setCapabilities] = useState<NewsCapabilities | null>(null);
  const [configFailed, setConfigFailed] = useState(false);
  const [result, setResult] = useState<NewsSearchResult | null>(null);
  const [resultQuery, setResultQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [configRetry, setConfigRetry] = useState(0);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const restored = useRef<NewsSearchDraft | null>(null);
  const initialized = useRef(false);
  const changed = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const requestNumber = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const focusResults = useRef(false);

  useEffect(() => {
    if (optionsOpen || !result || !focusResults.current) return;
    focusResults.current = false;
    // The dialog is closed by its effect cleanup after this render commits.
    const frame = requestAnimationFrame(() => {
      const heading = resultsHeading.current;
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [optionsOpen, result]);

  useEffect(() => {
    if (!relatedSearch) return;
    const frame = requestAnimationFrame(() => {
      controller.current?.abort();
      requestNumber.current++;
      changed.current = true;
      setSearching(false);
      setError('');
      setQuery(Array.from(relatedSearch.title.trim()).slice(0, 128).join(''));
      setPeriod('any');
      setOptionsOpen(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [relatedSearch]);

  useEffect(() => {
    try {
      const draft = decodeNewsSearchDraft(sessionStorage.getItem(NEWS_SEARCH_DRAFT_KEY));
      sessionStorage.removeItem('guanyu-news-search-v1');
      if (draft) { restored.current = draft; setQuery(draft.query); setProvider(draft.provider); setPeriod(draft.period); setResult(draft.result); setResultQuery(draft.query); changed.current = true; }
      else sessionStorage.removeItem(NEWS_SEARCH_DRAFT_KEY);
    } catch { /* Browsing still works when storage is unavailable. */ }
    initialized.current = true;
    return () => { controller.current?.abort(); };
  }, []);

  useEffect(() => {
    if (status !== 'authenticated' || !restored.current?.pending) return;
    const pending = restored.current.pending;
    restored.current = { ...restored.current, pending: null };
    try { sessionStorage.setItem(NEWS_SEARCH_DRAFT_KEY, encodeNewsSearchDraft(restored.current)); } catch {}
    void onSelect(pending);
  }, [status, onSelect]);

  useEffect(() => {
    const abort = new AbortController();
    fetch('/api/news/search', { signal: abort.signal, cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error('config');
      return response.json();
    }).then((data: NewsCapabilities) => {
      setCapabilities(data); setConfigFailed(false);
      if (initialized.current && !changed.current) setProvider(data.defaultProvider);
      if (!data.deepseekAvailable) setProvider('free');
    }).catch(() => { if (!abort.signal.aborted) setConfigFailed(true); });
    return () => abort.abort();
  }, [status, configRetry]);

  useEffect(() => {
    const refresh = () => setConfigRetry(previous => previous + 1);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);

  const deepseekUnavailable = {
    deployment_disabled: text('部署已关闭首页 DeepSeek 搜索。', 'Homepage DeepSeek search is disabled for this deployment.'),
    sign_in_required: text('登录后可使用已配置的 DeepSeek 搜索。', 'Sign in to use a configured DeepSeek search key.'),
    missing_credential: text('请在系统管理的「搜索设置」保存平台搜索密钥，或在账户设置保存有权限使用的个人搜索密钥。', 'Add a platform search key in System → Search settings or an eligible personal search key in Account settings.'),
    credential_unreadable: text('已保存的搜索密钥无法读取，请重新保存。', 'The saved search key could not be read. Save it again.'),
  };

  function persist(draft: NewsSearchDraft) {
    try { sessionStorage.setItem(NEWS_SEARCH_DRAFT_KEY, encodeNewsSearchDraft(draft)); return true; }
    catch { return false; }
  }

  async function search(useProvider = provider) {
    const value = query.trim();
    if (Array.from(value).length < 2 || Array.from(value).length > 128) { setError(text('请输入 2 至 128 个字符的关键词。', 'Enter 2–128 characters to search.')); input.current?.focus(); return; }
    controller.current?.abort();
    const abort = new AbortController(); controller.current = abort;
    const current = ++requestNumber.current;
    const requestedPeriod = useProvider === 'deepseek' ? 'any' : period;
    setSearching(true); setError(''); setProvider(useProvider);
    try {
      let response: Response | undefined;
      for (let attempt = 0; attempt < 8; attempt++) {
        response = await fetch('/api/news/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: value, provider: useProvider, period: requestedPeriod, language: normalizeReportLanguage(language) }), signal: abort.signal });
        if (response.status !== 409) break;
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); };
          const timer = setTimeout(() => { abort.signal.removeEventListener('abort', onAbort); resolve(); }, 2000);
          abort.signal.addEventListener('abort', onAbort, { once: true });
        });
      }
      const data = await response!.json();
      if (!response!.ok) throw new Error(language.startsWith('zh') ? data.error : 'News search is unavailable. Retry, use free news search, or paste an article.');
      if (current !== requestNumber.current) return;
      focusResults.current = true;
      setResult(data); setResultQuery(value); setOptionsOpen(false);
      persist({ query: value, provider: useProvider, period: requestedPeriod, result: data, pending: null });
    } catch (error) { if (!abort.signal.aborted && current === requestNumber.current) setError((error as Error).message || text('搜索失败，请重试。', 'Search failed. Please retry.')); }
    finally { if (current === requestNumber.current) setSearching(false); }
  }

  function choose(article: NewsArticle, confirmRss = false) {
    const saved = persist({ query: resultQuery || query || article.title.slice(0, 128), provider, period, result, pending: status === 'authenticated' ? null : article });
    if (!saved && status !== 'authenticated') { setError(text('浏览器无法保存选择，请先登录后再选择报道。', 'Your browser could not save this selection. Sign in before choosing an article.')); return; }
    return onSelect(article, status === 'authenticated' && confirmRss ? analysisQuote ?? undefined : undefined);
  }
  const actualSource = result?.providers.map(name => ({ bing: 'Bing News', brave: 'Brave News', searxng: 'SearXNG', duckduckgo: 'DuckDuckGo', deepseek: 'DeepSeek API' }[name] || name)).join(' / ');

  return <div id="news-search" className="news-home-content">
    <div className="news-home-heading">
      <h1 className="news-home-title">{text('新闻速览', 'News briefing')}</h1>
      <div className="flex gap-2">
        <Button ref={searchTrigger} size="icon" aria-haspopup="dialog" aria-label={text('搜索新闻', 'Search news')} title={text('搜索新闻', 'Search news')}
          onClick={event => { event.currentTarget.focus({ preventScroll: true }); setError(''); setOptionsOpen(true); }}><Search /></Button>
        <Button size="icon" aria-label={text('粘贴文章分析', 'Analyze your article')} title={text('粘贴文章分析', 'Analyze your article')}
          onClick={onOpenManual}><ClipboardPaste /></Button>
      </div>
    </div>
    <Dialog open={optionsOpen} initialFocus={input} onClose={() => {
      controller.current?.abort(); requestNumber.current++; setSearching(false); setOptionsOpen(false); setError('');
    }} title={text('搜索新闻','Search news')} closeLabel={text('关闭','Close')}>
    <form onSubmit={event => { event.preventDefault(); void search(); }} className="space-y-3" role="search" aria-label={text('搜索新闻', 'Search news')}>
      <label htmlFor="news-query" className="sr-only">{text('搜索新闻', 'Search news')}</label>
      <div className="news-search-row"><Input ref={input} id="news-query" type="search" autoComplete="off" maxLength={256} value={query} onChange={event=>setQuery(event.target.value)} placeholder={text('输入事件、人物或一句话','Enter an event, person or question')} className="min-w-0 flex-1"/><Button variant="primary" type="submit" disabled={searching||configFailed||!capabilities||status==='loading'}>{searching?<LoaderCircle className="animate-spin" aria-hidden="true"/>:<Search aria-hidden="true"/>}{text('搜索新闻','Search news')}</Button></div>
      <div id="news-search-options" className="news-search-options">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:max-w-2xl">
        <label className="ui-label">{text('搜索来源', 'Search source')}<Select aria-label={text('搜索来源', 'Search source')} className="mt-2" value={provider} disabled={!capabilities} onChange={event => { changed.current = true; setProvider(event.target.value as NewsProvider); if (event.target.value === 'deepseek') setPeriod('any'); }}><option value="free">{text('免费新闻搜索', 'Free news search')}</option><option value="deepseek" disabled={!capabilities?.deepseekAvailable}>DeepSeek API{!capabilities?.deepseekAvailable ? text('（未开放）', ' (unavailable)') : capabilities.deepseekSource === 'personal' ? text('（个人密钥）', ' (your key)') : text('（平台提供）', ' (platform)')}</option></Select></label>
        <label className="ui-label">{text('报道时间', 'Time range')}<Select aria-label={text('报道时间', 'Time range')} className="mt-2" value={period} disabled={provider === 'deepseek'} onChange={event => setPeriod(event.target.value as NewsPeriod)}>{[['any', text('不限时间', 'Any time')], ['day', text('近一天', 'Past day')], ['week', text('近一周', 'Past week')], ['month', text('近一月', 'Past month')]].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</Select></label>
      </div>
      {capabilities?.unavailableReason && capabilities.unavailableReason !== 'sign_in_required' && <p className="mb-2 text-xs text-[var(--color-text-muted)]">{deepseekUnavailable[capabilities.unavailableReason]}</p>}
      </div>
    </form>
    {configFailed && <p role="alert" className="text-sm text-[var(--color-danger)]">{text('搜索设置加载失败。', 'Search settings could not be loaded.')} <Button variant="ghost" type="button"  onClick={() => setConfigRetry(configRetry + 1)}>{text('重试', 'Retry')}</Button></p>}
    {searching && <p role="status" className="motion-feedback flex items-center gap-2 rounded-lg bg-[var(--color-surface-muted)] p-4 text-sm"><LoaderCircle size={18} className="animate-spin" aria-hidden="true" />{text('正在查找相关报道…', 'Finding related news…')}</p>}
    {error && <div role="alert" className="motion-feedback space-y-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-4 text-sm"><p>{error}</p>{provider === 'deepseek' && <Button variant="secondary" type="button"  onClick={() => { changed.current = true; void search('free'); }}>{text('改用免费新闻搜索', 'Use free news search')}</Button>}</div>}
    </Dialog>
    {!optionsOpen && error && <p role="alert">{error}</p>}
    {result && <section className="motion-content-enter" aria-labelledby="news-search-results">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)] pb-3 text-sm"><h2 id="news-search-results" ref={resultsHeading} tabIndex={-1} className="min-w-0 scroll-mt-24 break-words font-semibold">{text(`“${resultQuery}”的搜索结果`, `Results for “${resultQuery}”`)} · {result.articles.length}</h2><p className="text-xs text-[var(--color-text-muted)]">{actualSource || text('未返回结果', 'No results')}{result.cached ? text(' · 缓存结果', ' · Cached') : ''}</p></div>
      {!result.articles.length && <p className="py-8 text-sm text-[var(--color-text-muted)]">{text('没有找到匹配报道。试试更具体的事件、人物，或放宽时间范围。', 'No matching reports. Try a more specific event or person, or broaden the time range.')}</p>}
      <ol className="divide-y divide-[var(--color-border)]">{result.articles.map(article => <li key={article.url} className="grid min-w-0 gap-3 py-5 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div className="min-w-0"><p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--color-text-muted)]"><span>{article.source}</span>{article.publishedAt ? <time dateTime={article.publishedAt}>{new Date(article.publishedAt).toLocaleDateString(language)}</time> : <span>{text('发布时间未知', 'Publication date unknown')}</span>}</p><h3 className="mt-2 text-base font-semibold leading-relaxed"><a href={article.url} target="_blank" rel="noopener noreferrer" className="break-words hover:text-[var(--color-link)]">{article.title}</a></h3>{article.snippet && <p className="mt-2 line-clamp-3 break-words text-sm leading-relaxed text-[var(--color-text-muted)]">{article.snippet}</p>}</div>
        <div className="flex flex-wrap items-center gap-3 sm:flex-col sm:items-end sm:justify-center"><Button variant="secondary" type="button" disabled={busy || status === 'loading'}  aria-label={text(`分析这篇：${article.title}`, `Analyze article: ${article.title}`)} onClick={() => choose(article)}>{text('分析这篇', 'Analyze article')}</Button><a href={article.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1 text-xs text-[var(--color-link)]">{text('查看原文', 'Open original')}<ArrowUpRight size={14} aria-hidden="true" /></a></div>
      </li>)}</ol>
    </section>}
    {result ? <Button variant="ghost" onClick={() => {
      searchTrigger.current?.focus();
      setResult(null);
      persist({ query: resultQuery || query, provider, period, result: null, pending: null });
    }}>{text('返回新闻速览','Back to news briefing')}</Button> : <HomeNewsFeed onSelect={article => choose(article, true)} busy={busy} canAnalyze={canAnalyze && Boolean(analysisQuote)} cost={analysisQuote?.costCents ?? null}/>}
  </div>;
}
