'use client';

import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import PublisherPhoto from './PublisherPhoto';
import { ArchiveSearch, useArchive } from './ArchiveSearch';
import { RefreshCw, Search } from 'lucide-react';
import Dialog from '@/components/ui/Dialog';
import { Button, ButtonLink, Select } from '@/components/ui/controls';
import { useUiLanguage } from './LanguageProvider';
import { useSession } from 'next-auth/react';
import { formatCreditCents } from '@/lib/platform-model-core.mjs';
import { adoptSharedNews, readBrowserNews, saveBrowserNews, type BrowserNewsSnapshot } from '@/lib/home-news-client';
import { AGENT_PUSH_SOURCE_ID, HOME_NEWS_REFRESH_MS, type HomeHeadline, type HomeNewsResponse, type HomeNewsStory } from '@/lib/home-news-types';
import type { NewsArticle } from '@/lib/news-search-types';
import { newsDate } from '@/lib/news-search-core';

function NewsModeTabs({ mode, zh, onChange }: { mode: 'hot' | 'latest'; zh: boolean; onChange: (mode: 'hot' | 'latest') => void }) {
  return <div className="news-feed-tabs motion-tabs" data-mode={mode}>
    {(['hot', 'latest'] as const).map(item => <Button key={item} variant="tab" aria-pressed={mode === item} onClick={() => onChange(item)}>
      {item === 'hot' ? (zh ? '热点' : 'Hot topics') : (zh ? '最新' : 'Latest')}
    </Button>)}
  </div>;
}

const HOVER_TILT = '(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)';

function NewsCard({ story, onOpen }: { story: HomeNewsStory; onOpen: () => void }) {
  const frame = useRef(0);
  const { headline } = story;

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  function tilt(event: PointerEvent<HTMLElement>) {
    if (event.pointerType !== 'mouse' || !window.matchMedia(HOVER_TILT).matches) return;
    const card = event.currentTarget;
    const { clientX, clientY } = event;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const { left, top, width, height } = card.getBoundingClientRect();
      if (!width || !height) return;
      const position = (value: number, start: number, size: number) => Math.max(-1, Math.min(1, (value - start) / size * 2 - 1));
      card.style.setProperty('--news-tilt-x', `${-2 * position(clientY, top, height)}deg`);
      card.style.setProperty('--news-tilt-y', `${2.5 * position(clientX, left, width)}deg`);
    });
  }

  function resetTilt(event: PointerEvent<HTMLElement>) {
    cancelAnimationFrame(frame.current);
    event.currentTarget.style.removeProperty('--news-tilt-x');
    event.currentTarget.style.removeProperty('--news-tilt-y');
  }

  return <article className="news-card motion-news-card" onPointerMove={tilt} onPointerLeave={resetTilt} onPointerCancel={resetTilt}>
    <div className="news-card-surface">
      <PublisherPhoto className="news-card-photo" src={story.imageHref} source={headline.publisherName || headline.sourceName || headline.publisher} />
      <Button variant="ghost" className="news-card-trigger" onClick={onOpen}>
        <span className="news-card-copy">
          <span className="news-card-source">{headline.publisherName || headline.sourceName || headline.publisher}</span>
          <span className="news-card-title">{headline.title}</span>
        </span>
      </Button>
    </div>
  </article>;
}

function NewsFeedSkeleton({ compact }: { compact: boolean }) {
  return <div className="news-card-grid news-feed-placeholder" data-compact={compact} aria-hidden="true">
    {Array.from({ length: compact ? 3 : 12 }, (_, index) => (
      <div key={index} className="news-card-surface news-card-skeleton">
        <span className="news-card-photo news-card-skeleton-photo" />
        <span className="news-card-skeleton-copy" />
      </div>
    ))}
  </div>;
}

function NewsDetail({ story, close, analyze, disabled, active, cost, asOf, signedIn }: {
  story: HomeNewsStory; close: () => void; analyze: () => void;
  disabled: boolean; active: boolean; cost: number | null; asOf: string; signedIn: boolean;
}) {
  const { language } = useUiLanguage();
  const zh = language.startsWith('zh');
  const { headline } = story;
  const related = story.reports.filter((report, index, reports) =>
    reports.findIndex(item => (item.originalPublisher || item.publisher) === (report.originalPublisher || report.publisher)) === index);
  const validTime = Number.isFinite(Date.parse(headline.publishedAt))
    && Date.parse(headline.publishedAt) <= Date.parse(asOf) + 5 * 60_000;
  return <Dialog open onClose={close} title={headline.title} closeLabel={zh ? '关闭' : 'Close'}>
    <div className="space-y-4">
      <p className="news-detail-meta">
        {headline.publisherName || headline.sourceName}
        {' · '}
        {validTime ? <time dateTime={headline.publishedAt}>
          {new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(headline.publishedAt))}
        </time> : zh ? '发布时间未知' : 'Date unknown'}
      </p>
      {headline.summary && <p>{headline.summary}</p>}
      {story.isHot && <div className="news-detail-evidence">
        {headline.sourceId === AGENT_PUSH_SOURCE_ID && <p>{zh ? '智能体推送' : 'Agent push'}</p>}
        {story.sourceCount >= 2 && <p>{zh ? `${story.sourceCount} 家独立媒体报道` : `Covered by ${story.sourceCount} independent publishers`}</p>}
        <ul>
          {related.map(report => <li key={report.id}><a href={report.url} target="_blank" rel="noopener noreferrer">{report.publisherName || report.sourceName} · {report.title}</a></li>)}
          {story.index && <li><a href={story.index.url} target="_blank" rel="noopener noreferrer">{zh ? 'Google 新闻头条' : 'Google News headline'}</a></li>}
        </ul>
      </div>}
      <div className="flex flex-wrap items-center gap-2">
        <ButtonLink href={headline.url} target="_blank" rel="noopener noreferrer">{zh ? '查看原文' : 'Open original'}</ButtonLink>
        <Button variant="primary" disabled={disabled} busy={active} onClick={analyze}>
          {active ? (zh ? '分析中…' : 'Analyzing…') : (signedIn ? (zh ? '确认分析' : 'Confirm analysis') : (zh ? '登录后继续' : 'Sign in to continue'))}
          {signedIn && cost !== null && !active ? ` · ${formatCreditCents(cost)} ${zh ? '点' : 'credits'}` : ''}
        </Button>
      </div>
    </div>
  </Dialog>;
}

type FeedProps = {
  onSelect: (article: NewsArticle) => Promise<void> | void;
  busy: boolean;
  canAnalyze: boolean;
  cost: number | null;
};

export default function HomeNewsFeed(props: FeedProps) {
  const { language } = useUiLanguage();
  const { data: session, status } = useSession();
  const identity = status === 'authenticated' ? session.user?.id : status === 'unauthenticated' ? 'guest' : undefined;
  return <NewsFeed key={JSON.stringify([language, identity])} {...props} identity={identity} signedIn={status === 'authenticated'} />;
}

function NewsFeed({ onSelect, busy, canAnalyze, cost, identity, signedIn }: FeedProps & { identity?: string; signedIn: boolean }) {
  const { language } = useUiLanguage();
  const zh = language.startsWith('zh');
  const storageKey = `guanyu:home-news:v2:${language}:${signedIn ? 'account' : 'guest'}`;
  const [data, setData] = useState<HomeNewsResponse | null>(null);
  const [initialLoad, setInitialLoad] = useState<'restoring' | 'loading' | 'ready'>('restoring');
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [modePreference, setModePreference] = useState<'auto' | 'hot' | 'latest'>('auto');
  const [source, setSource] = useState('all');
  const [expanded, setExpanded] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const archiveTrigger = useRef<HTMLButtonElement>(null);
  const [columns, setColumns] = useState(1);
  useEffect(() => {
    const desktop = matchMedia('(min-width: 1024px)');
    const tablet = matchMedia('(min-width: 640px)');
    const resize = () => setColumns(desktop.matches ? 3 : tablet.matches ? 2 : 1);
    resize();
    const queries = [desktop, tablet];
    queries.forEach(query => query.addEventListener('change', resize));
    return () => queries.forEach(query => query.removeEventListener('change', resize));
  }, []);
  const limit = columns * (expanded ? 8 : 4);
  const [active, setActive] = useState('');
  const [selected, setSelected] = useState<HomeNewsStory | null>(null);
  const snapshot = useRef<BrowserNewsSnapshot | null>(null);
  const controller = useRef<AbortController | null>(null);
  const followup = useRef<number | undefined>(undefined);
  const lastCheck = useRef(0);
  const choosing = useRef(false);

  const show = useCallback((next: BrowserNewsSnapshot) => {
    snapshot.current = next;
    setData(next.data);
  }, []);

  const load = useCallback(async function sync(manual = false, checkStale = true) {
    if (!identity || (!manual && controller.current)) return;
    controller.current?.abort();
    window.clearTimeout(followup.current);
    const abort = new AbortController();
    controller.current = abort;
    if (manual) {
      setRefreshing(true);
      setError('');
    } else {
      lastCheck.current = Date.now();
    }
    try {
      const url = `/api/news/home?locale=${encodeURIComponent(language)}`;
      const etag = snapshot.current?.etag;
      const options: RequestInit = {
        method: manual ? 'POST' : 'GET',
        cache: 'no-store',
        signal: abort.signal,
        headers: !manual && etag ? { 'If-None-Match': etag } : undefined,
      };
      let response = await fetch(url, options);
      for (let attempt = 0; !manual && response.status === 409 && attempt < 8; attempt++) {
        await new Promise(resolve => window.setTimeout(resolve, 2000));
        abort.signal.throwIfAborted();
        response = await fetch(url, options);
      }
      if (response.status === 304) return;
      if (!response.ok) {
        if (response.status === 429) throw new Error('rate_limit');
        throw new Error('feed_unavailable');
      }
      const payload = await response.json() as HomeNewsResponse;
      if (abort.signal.aborted) return;
      const previous = snapshot.current;
      const next = manual
        ? { data: payload, etag: null, manual: true }
        : adoptSharedNews(previous, payload, response.headers.get('etag'));
      if (previous?.data !== next.data) show(next);
      else snapshot.current = next;
      saveBrowserNews(storageKey, identity, next);
      setError('');
      if (payload.stale && checkStale) {
        followup.current = window.setTimeout(() => void sync(false, false), 15_000);
      }
    } catch (failure) {
      if (abort.signal.aborted || (!manual && snapshot.current)) return;
      const limited = failure instanceof Error && failure.message === 'rate_limit';
      setError(limited
        ? (zh ? '刷新过于频繁，请稍后再试。' : 'Too many refreshes. Try again in a few minutes.')
        : (zh ? '新闻暂时无法读取，请刷新或使用关键词搜索。' : 'News is unavailable. Refresh or search a topic.'));
    } finally {
      if (controller.current === abort) {
        controller.current = null;
        setInitialLoad('ready');
        if (manual) setRefreshing(false);
      }
    }
  }, [identity, language, show, storageKey, zh]);

  useEffect(() => {
    if (!identity) return;
    let mounted = true;
    queueMicrotask(() => {
      if (!mounted) return;
      const cached = readBrowserNews(storageKey, identity);
      if (cached) show(cached);
      else setInitialLoad('loading');
      void load();
    });

    function checkWhenVisible() {
      if (document.visibilityState === 'visible' && Date.now() - lastCheck.current >= 60_000) void load();
    }
    function scheduleNextHour() {
      return window.setTimeout(() => {
        if (document.visibilityState === 'visible') void load();
        hourly = scheduleNextHour();
      }, HOME_NEWS_REFRESH_MS - Date.now() % HOME_NEWS_REFRESH_MS + 1000);
    }

    let hourly = scheduleNextHour();
    document.addEventListener('visibilitychange', checkWhenVisible);
    return () => {
      mounted = false;
      controller.current?.abort();
      controller.current = null;
      window.clearTimeout(followup.current);
      window.clearTimeout(hourly);
      document.removeEventListener('visibilitychange', checkWhenVisible);
    };
  }, [identity, load, show, storageKey]);

  const selectedSource = data?.sources.some(item => item.id === source) ? source : 'all';
  const mode = modePreference === 'auto' ? (data?.hotCount === 0 ? 'latest' : 'hot') : modePreference;
  const archive = useArchive(language, selectedSource, data?.fetchedAt);
  function closeArchive() {
    setArchiveOpen(false);
    archive.setKeyword('');
    setExpanded(false);
    archiveTrigger.current?.focus();
  }
  const rankedStories = data?.stories || [];
  const reportsById = new Map(rankedStories.flatMap(story => story.reports.map(report => [report.id, story] as const)));
  const asLatestStory = (headline: HomeHeadline): HomeNewsStory => {
    const story = reportsById.get(headline.id);
    return {
      reports: [headline],
      sourceCount: 1,
      isHot: false,
      ...story,
      id: headline.id,
      headline,
      latestAt: headline.publishedAt,
      imageHref: headline.imageHref,
    };
  };
  const stories = archive.keyword ? (archive.headlines || []).map(asLatestStory) : mode === 'hot'
    ? rankedStories.filter(story => story.isHot).flatMap(story => {
      if (selectedSource === 'all') return [story];
      const headline = story.reports.find(report => report.sourceId === selectedSource);
      return headline ? [{ ...story, headline, imageHref: headline.imageHref }] : [];
    })
    : (data?.sourceHeadlines
      ? selectedSource === 'all' ? Object.values(data.sourceHeadlines).flat() : data.sourceHeadlines[selectedSource] || []
      : rankedStories.flatMap(story => story.reports).filter(report => selectedSource === 'all' || report.sourceId === selectedSource)
    ).map(asLatestStory)
      .sort((a, b) => (Date.parse(b.latestAt) || 0) - (Date.parse(a.latestAt) || 0))
      .filter((story, index, rows) => rows.findIndex(row => row.headline.url === story.headline.url) === index);
  const visibleStories = stories.slice(0, limit);
  const initialPending = !data && (initialLoad !== 'ready' || refreshing);
  const awaitingResults = archive.keyword ? archive.loading && !archive.headlines : initialPending;
  const fetchedAt = data ? Date.parse(data.fetchedAt) : NaN;
  const lastUpdated = Number.isFinite(fetchedAt)
    ? new Intl.DateTimeFormat(language, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(fetchedAt)
    : '';
  let feedStatus = lastUpdated ? (zh ? `新闻更新于 ${lastUpdated}` : `News updated ${lastUpdated}`) : '';
  if (archive.keyword) {
    feedStatus = archive.loading
      ? (zh ? `正在搜索近 7 天的报道 · “${archive.keyword}”` : `Searching the past 7 days for “${archive.keyword}”…`)
      : (zh ? `近 7 天的报道 · “${archive.keyword}”` : `Reports from the past 7 days · “${archive.keyword}”`);
  } else if (initialPending) {
    feedStatus = zh ? '正在同步新闻与热点…' : 'Loading news and topic coverage…';
  } else if (refreshing) {
    feedStatus = zh ? '正在刷新新闻…' : 'Refreshing news…';
  }
  async function analyze(story:HomeNewsStory){if(choosing.current||busy)return;choosing.current=true;setActive(story.id);try{await onSelect({title:story.headline.title,url:story.headline.url,source:story.headline.publisherName || story.headline.sourceName,snippet:story.headline.summary||'',publishedAt:newsDate(story.headline.publishedAt),provider:'rss',pushRef:story.headline.pushRef})}finally{choosing.current=false;setActive('')}}
  return <section className="home-news" aria-label={zh?'RSS 新闻推荐':'RSS news recommendations'}>
    <div className="news-feed-toolbar">
      <NewsModeTabs mode={mode} zh={zh} onChange={next => {
        setModePreference(next); setExpanded(false); archive.setKeyword(''); setArchiveOpen(false);
      }} />
      <div className="news-source-tools">
        <Select aria-label={zh ? '新闻源筛选' : 'News source'} className="news-source-filter" value={selectedSource}
          onChange={event => {
            setSource(event.target.value);
            const nextSource = event.target.value;
            setModePreference(nextSource === 'all' ? 'auto' : nextSource === AGENT_PUSH_SOURCE_ID ? 'hot' : 'latest');
            setExpanded(false);
          }}>
          <option value="all">{zh ? '全部新闻源' : 'All sources'}</option>
          {data?.sources.map(item => <option key={item.id} value={item.id}>{zh ? item.nameZh || item.name : item.name}</option>)}
        </Select>
        <Button size="icon" disabled={!identity} busy={refreshing} onClick={() => void load(true)}
          aria-label={zh ? '刷新新闻' : 'Refresh news'} title={zh ? '刷新新闻' : 'Refresh news'}><RefreshCw /></Button>
        <Button size="icon" ref={archiveTrigger} aria-expanded={archiveOpen}
          onClick={() => archiveOpen ? closeArchive() : setArchiveOpen(true)}
          aria-label={zh ? '搜索新闻源' : 'Search feeds'} title={zh ? '搜索新闻源' : 'Search feeds'}><Search /></Button>
      </div>
    </div>
    {archiveOpen && <ArchiveSearch zh={zh} onSearch={term => {
      setExpanded(false);
      if (term && term === archive.keyword) archive.retry();
      else archive.setKeyword(term);
    }} onClose={closeArchive} />}
    <p role="status" className="news-feed-status">{feedStatus}</p>
    {archive.error && <div role="alert" className="news-feed-notice">
      <p>{zh ? '新闻源搜索失败' : 'Archive unavailable'}</p>
      <Button onClick={archive.retry}>{zh ? '重试' : 'Retry'}</Button>
    </div>}
    {error && <div role="alert" className="news-feed-notice"><p>{error}</p><Button busy={refreshing} onClick={() => void load(true)}>{zh ? '重试' : 'Retry'}</Button></div>}
    <div aria-busy={awaitingResults || refreshing || archive.loading}>
      {awaitingResults ? <NewsFeedSkeleton compact={!!archive.keyword} /> : stories.length > 0 ? <>
        <div className="news-card-grid">
          {visibleStories.map(story => <NewsCard key={story.headline.id} story={story} onOpen={() => setSelected(story)} />)}
        </div>
        {stories.length > columns * 4 && <div className="news-feed-more">
          <Button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? (zh ? '收起' : 'Show less') : (zh ? '查看更多报道' : 'More reports')}
          </Button>
        </div>}
      </> : !archive.error && (data || !error) && <p className="news-feed-notice">
        {archive.keyword
          ? (zh ? '近 7 天没有找到匹配报道。试试其他关键词或新闻源。' : 'No matching reports from the past 7 days. Try another keyword or news source.')
          : (zh ? '当前筛选下暂无报道。可以切换“最新”、选择其他新闻源，或搜索关键词。' : 'No reports match these filters. Try Latest, another source, or a keyword search.')}
      </p>}
    </div>
    {selected && <NewsDetail story={selected} asOf={data?.fetchedAt || ''} cost={cost} signedIn={signedIn}
      close={() => setSelected(null)} active={active === selected.id}
      disabled={busy || !!active || !identity || (signedIn && !canAnalyze)}
      analyze={() => {
        const story = selected;
        setSelected(null);
        void analyze(story);
      }} />}
  </section>;
}
