'use client';

import { useUiLanguage } from '@/components/LanguageProvider';
import { Button, ButtonLink, Panel } from '@/components/ui/controls';
import Link from 'next/link';
import { useEffect, useState } from 'react';

type Report = { id: string; title: string; newsSummary: string; createdAt: string; recentViews?: number };
type ReportLists = { latest: Report[]; hot: Report[] };

export default function HomeReportLists() {
  const { language } = useUiLanguage();
  const zh = language.startsWith('zh');
  const [lists, setLists] = useState<ReportLists | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium' });
  const number = new Intl.NumberFormat(language);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/audits/home', { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error('Reports unavailable');
        return response.json();
      })
      .then(setLists)
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt]);

  const groups = [
    { id: 'latest', title: zh ? '最新报告' : 'Latest reports', empty: zh ? '有新公开报告时会显示在这里。' : 'New public reports will appear here.' },
    { id: 'hot', title: zh ? '最热报告' : 'Most read reports', empty: zh ? '近 7 天暂无已记录的有效浏览。' : 'No eligible views have been recorded in the past 7 days.' },
  ] as const;

  return <section aria-labelledby="home-reports-title" className="mt-6 space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 id="home-reports-title" className="ui-panel-title">{zh ? '公开报告' : 'Public reports'}</h2>
      <ButtonLink href="/audits" variant="ghost">{zh ? '浏览全部报告' : 'Browse all reports'}</ButtonLink>
    </div>
    {failed && <div className="flex flex-wrap items-center gap-3">
      <p role="alert" className="text-sm text-[var(--color-text-muted)]">{zh ? '暂时无法加载公开报告。' : 'Public reports are temporarily unavailable.'}</p>
      <Button variant="secondary" onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>{zh ? '重试' : 'Retry'}</Button>
    </div>}
    <div className="grid items-start gap-4 md:grid-cols-2" aria-busy={!lists && !failed}>
      {groups.map(group => <Panel key={group.id} aria-labelledby={`home-${group.id}-reports`} className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 id={`home-${group.id}-reports`} className="ui-panel-title">{group.title}</h3>
          {group.id === 'hot' && <p className="text-sm text-[var(--color-text-muted)]">{zh ? '近 7 天已记录的有效浏览' : 'Eligible views recorded in the past 7 days'}</p>}
        </div>
        {!lists && !failed && <p role="status" className="mt-4 text-sm text-[var(--color-text-muted)]">{zh ? '正在加载报告…' : 'Loading reports…'}</p>}
        {lists && (lists[group.id].length ? <ul className="mt-2 divide-y divide-[var(--color-border)]">
          {lists[group.id].map(report => <li key={report.id} className="space-y-1 py-3 last:pb-0">
            <h4 className="break-words font-semibold"><Link prefetch={false} className="text-[var(--color-link)] hover:underline" href={`/audits/${encodeURIComponent(report.id)}`}>{report.title}</Link></h4>
            {report.newsSummary && <p className="line-clamp-2 break-words text-sm leading-relaxed text-[var(--color-text-muted)]">{report.newsSummary}</p>}
            <div className="flex flex-wrap gap-x-3 text-xs text-[var(--color-text-muted)]">
              <time dateTime={report.createdAt}>{date.format(new Date(report.createdAt))}</time>
              {report.recentViews !== undefined && <span>{zh ? `${number.format(report.recentViews)} 次有效浏览` : `${number.format(report.recentViews)} eligible views`}</span>}
            </div>
          </li>)}
        </ul> : <p className="mt-4 text-sm text-[var(--color-text-muted)]">{group.empty}</p>)}
      </Panel>)}
    </div>
  </section>;
}
