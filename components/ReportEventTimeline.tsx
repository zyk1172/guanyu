import { Panel } from '@/components/ui/controls';
import { evidenceUrl } from '@/lib/report-evidence';
import type { ReportTimeline } from '@/lib/report-timeline';
import type { ReportLanguage } from '@/lib/types';

export default function ReportEventTimeline({ timeline, language }: { timeline: ReportTimeline; language: ReportLanguage }) {
  const zh = language.startsWith('zh');
  const label = zh ? '事件脉络' : 'Event timeline';
  const statuses = zh
    ? { reported: '报道', official: '官方通报', disputed: '来源有分歧' }
    : { reported: 'Reported', official: 'Official statement', disputed: 'Sources disagree' };
  const day = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone: 'UTC' });
  const month = new Intl.DateTimeFormat(language, { year: 'numeric', month: 'long', timeZone: 'UTC' });
  const format = (value: string) => value.length === 7 ? month.format(new Date(value + '-01T00:00:00Z')) : day.format(new Date(value));

  return <Panel id="report-event-timeline" data-reading-section={label} aria-labelledby="report-timeline-title">
    <h2 id="report-timeline-title" className="ui-panel-title">{label}</h2>
    {timeline.status === 'available' ? <>
      <p className="mt-1 text-sm text-[var(--color-text-muted)]">
        {zh ? '检索截至 ' : 'Search through '}<time dateTime={timeline.asOf}>{format(timeline.asOf)}</time>
      </p>
      <ol className="ms-1 mt-5 space-y-5 border-s border-[var(--color-border)] ps-4">
        {timeline.entries.map(entry => <li key={entry.date + entry.title} className="relative min-w-0 before:absolute before:top-2 before:-start-[21px] before:size-2 before:rounded-full before:bg-[var(--color-primary)]">
          <div className="flex flex-wrap gap-x-3 text-sm text-[var(--color-text-muted)]">
            <time dateTime={entry.date}>{format(entry.date)}</time>
            <span>{statuses[entry.status]}</span>
          </div>
          <h3 className="mt-1 break-words font-semibold">{entry.title}</h3>
          <p className="mt-1 break-words leading-relaxed">{entry.summary}</p>
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {entry.sources.map(source => {
              const url = evidenceUrl(source.url);
              if (!url) return null;
              return <li key={url} className="max-w-full break-words">
                <a className="text-[var(--color-link)] underline underline-offset-2" href={url} target="_blank" rel="noopener noreferrer">{source.title}</a>
                {source.publishedAt && source.publishedAt !== entry.date && <span className="block text-[var(--color-text-muted)]">{zh ? '来源发布于 ' : 'Published '}<time dateTime={source.publishedAt}>{format(source.publishedAt)}</time></span>}
              </li>;
            })}
          </ul>
        </li>)}
      </ol>
    </> : <p className="mt-2 text-sm leading-relaxed text-[var(--color-text-muted)]">
      {timeline.status === 'unavailable'
        ? (zh ? '当前模型未启用联网，暂时无法梳理事件脉络。' : 'Web research is disabled for this model.')
        : (zh ? '本次检索暂未找到足够的可核对材料，无法可靠地排列事件经过。' : 'This search did not return enough verifiable material to establish the sequence.')}
    </p>}
  </Panel>;
}
