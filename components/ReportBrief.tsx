import { getReportText } from '@/lib/report-display-core.mjs';
import type { ReportReading } from '@/lib/report-reading';
import type { ReportLanguage } from '@/lib/types';
import ReportText from './ReportText';

export default function ReportBrief({ reading, language }: { reading: ReportReading; language: ReportLanguage }) {
  if (!reading.paragraphs.length) return null;
  const copy = (key: string) => getReportText(key, language);
  return (
    <article id="report-brief" data-reading-section={copy('readerArticle')} aria-label={copy('readerArticle')} className="report-brief">
      <div className="report-prose">
        {reading.paragraphs.map((paragraph, index) => (
          <div key={index}>
            <p><ReportText>{paragraph.text}</ReportText></p>
            {paragraph.evidence.length ? (
              <details className="report-paragraph-evidence" suppressHydrationWarning>
                <summary>{copy('inspectEvidence')}</summary>
                <ul className="report-source-notes space-y-4">
                  {paragraph.evidence.map((evidence, findingIndex) => (
                    <li key={findingIndex} className="space-y-3">
                      {evidence.finding && <p className="font-semibold">{evidence.finding}</p>}
                      {evidence.originalQuote && (
                        <div>
                          <p className="text-xxs">{copy('originalExcerpt')}</p>
                          <blockquote>{evidence.originalQuote}</blockquote>
                          {reading.originalUrl && (
                            <a href={reading.originalUrl} target="_blank" rel="noopener noreferrer" className="break-words underline">
                              {copy('showOriginal')}
                            </a>
                          )}
                        </div>
                      )}
                      {evidence.sources.map(source => (
                        <div key={source.url}>
                          <p>
                            <a href={source.url} target="_blank" rel="noopener noreferrer" className="break-words underline">{source.title}</a>
                            {source.page && <span> · {copy('sourcePage').replace('{page}', source.page)}</span>}
                            {source.kind === 'search' && <span> · {copy('searchLead')}</span>}
                          </p>
                          {source.excerpt && (
                            <div className="mt-1">
                              <p className="text-xxs">{copy('sourceExcerpt')}</p>
                              <blockquote>{source.excerpt}</blockquote>
                            </div>
                          )}
                        </div>
                      ))}
                      {!evidence.originalQuote && !evidence.sources.length && <p>{copy('missingReaderEvidence')}</p>}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        ))}
      </div>
    </article>
  );
}
