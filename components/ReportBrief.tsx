import PublisherPhoto from './PublisherPhoto';
import { getReportText } from '@/lib/report-display-core.mjs';
import type { ReportReading } from '@/lib/report-reading';
import type { ReportLanguage } from '@/lib/types';
import { Panel } from './ui/controls';
import { ReportDisclosure } from './ReportDisclosure';
import ReportText from './ReportText';

export default function ReportBrief({ reading, language, conclusion, auditId, source }: { auditId?: string; source?: string; reading: ReportReading; language: ReportLanguage; conclusion?: string }) {
  if (!reading.paragraphs.length && !conclusion) return null;
  const existing = reading.paragraphs.find(paragraph => paragraph.text === conclusion);
  const copy = (key: string) => getReportText(key, language);
  return (
    <Panel as="article" id="report-brief" data-reading-section={copy('readerArticle')} aria-label={copy('readerArticle')} className="report-brief">
      <h2 className="ui-panel-title mb-3">{copy('readerArticle')}</h2>
      <div className="brief-columns">
      <PublisherPhoto className="brief-photo" auditId={auditId} source={source || ''} />
      <div className="report-prose">
        {conclusion && !existing && <div id="report-conclusion" className="report-lead"><p><ReportText>{conclusion}</ReportText></p></div>}
        {reading.paragraphs.map((paragraph, index) => (
          <div key={index} id={paragraph === existing ? 'report-conclusion' : undefined} className={paragraph === existing ? 'report-lead' : undefined}>
            <p><ReportText>{paragraph.text}</ReportText></p>
            <ParagraphEvidence paragraph={paragraph} originalUrl={reading.originalUrl} language={language} />
          </div>
        ))}
      </div>
      </div>
    </Panel>
  );
}

export function ParagraphEvidence({ paragraph, originalUrl, language }: {
  paragraph?: ReportReading['paragraphs'][number]; originalUrl?: string; language: ReportLanguage;
}) {
  if (!paragraph?.evidence.some(item => item.originalQuote || item.sources.length)) return null;
  const copy = (key: string) => getReportText(key, language);
  return (
    <ReportDisclosure language={language} label={copy('readerEvidence')}>
      <ul className="report-source-notes space-y-4">
        {paragraph.evidence.map((evidence, findingIndex) => (
          <li key={findingIndex} className="space-y-3">
            {evidence.finding && <p className="font-semibold">{evidence.finding}</p>}
            {evidence.originalQuote && (
              <div>
                <p className="text-xxs">{copy('originalExcerpt')}</p>
                <blockquote>{evidence.originalQuote}</blockquote>
                {originalUrl && (
                  <a href={originalUrl} target="_blank" rel="noopener noreferrer" className="break-words underline">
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
    </ReportDisclosure>
  );
}
