'use client';

import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { Button, Input } from './ui/controls';
import type { HomeHeadline } from '@/lib/home-news-types';

export function useArchive(language: string, source: string, revision?: string) {
  const [keyword, setKeyword] = useState('');
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ url: string; request: string; headlines?: HomeHeadline[]; failed?: boolean }>();
  const url = keyword ? '/api/news/home?' + new URLSearchParams({ locale: language, source, keyword }) : '';
  const request = JSON.stringify([url, revision, retry]);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    fetch(url, { signal: controller.signal, cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error('archive_unavailable');
      const { headlines } = await response.json();
      if (!Array.isArray(headlines)) throw new Error('archive_unavailable');
      if (!controller.signal.aborted) setResult({ url, request, headlines });
    }).catch(() => {
      if (!controller.signal.aborted) {
        setResult(previous => ({ url, request, failed: true, headlines: previous?.url === url ? previous.headlines : undefined }));
      }
    });
    return () => controller.abort();
  }, [url, request]);
  return {
    keyword, setKeyword, loading: !!url && request !== result?.request,
    error: !!url && request === result?.request && !!result.failed,
    headlines: url === result?.url ? result.headlines : undefined,
    retry: () => setRetry(n => n + 1),
  };
}

export function ArchiveSearch({ zh, onSearch, onClose }: {
  zh: boolean; onSearch: (term: string) => void; onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const label = zh ? '搜索近 7 天的标题和摘要' : 'Search titles and summaries from the past 7 days';
  useEffect(() => { input.current?.focus(); }, []);
  return <form role="search" aria-label={label} className="news-archive"
    onKeyDown={event => { if (event.key === 'Escape') onClose(); }}
    onSubmit={event => { event.preventDefault(); onSearch(input.current!.value.trim()); }}>
    <Input ref={input} type="search" aria-label={label} placeholder={label} maxLength={128}
      onChange={event => { if (!event.target.value) onSearch(''); }} />
    <Button type="submit" variant="primary" size="icon" aria-label={zh ? '搜索已收录新闻' : 'Search archive'}><Search /></Button>
    <Button variant="ghost" size="icon" aria-label={zh ? '退出新闻源搜索' : 'Close archive search'} onClick={onClose}><X /></Button>
  </form>;
}
