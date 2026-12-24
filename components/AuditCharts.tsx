import { getReportText } from '@/lib/report-display-core.mjs';
import type { DeepAnalysisResult, ReportScores } from '@/lib/types';
import ReportText from './ReportText';

const metrics = [
  ['credibility', 'credibility', 'scoreHelpCredibility'],
  ['informationCompleteness', 'informationCompleteness', 'scoreHelpCompleteness'],
  ['evidenceStrength', 'evidenceStrength', 'scoreHelpEvidence'],
  ['narrativeBias', 'narrativeBias', 'scoreHelpBias'],
  ['speculationRisk', 'speculationUncertainty', 'scoreHelpRisk'],
] as const;

// SVG attributes work without inline CSS, layout measurements or a hover-only tooltip.
export function ScoreBars({ scores, reasons, language, showHelp }: {
  scores: Partial<ReportScores>; showHelp?: boolean; reasons?: Partial<Record<keyof ReportScores, string>>; language: string;
}) {
  const text = (key: string) => getReportText(key, language);
  return <div>
    <dl className="report-bars">
      {metrics.map(([key, label, help]) => {
        const value = scores[key];
        if (typeof value !== 'number' || !Number.isFinite(value)) return null;
        return <div key={key}>
          <dt>{text(label)}</dt>
          <dd>
            <svg viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true">
              <rect width="100" height="8" fill="var(--color-border)" />
              <rect width={Math.max(0, Math.min(value, 100))} height="8" fill={key === 'narrativeBias' || key === 'speculationRisk' ? 'var(--color-chart-warning)' : 'var(--color-primary)'} />
            </svg>
            <strong>{value}<span className="sr-only"> / 100</span></strong>
          </dd>
          {(reasons || showHelp) && <dd className="report-score-reason">{text(help)}{reasons && <> · <ReportText>{reasons[key] || text('insufficientMaterial')}</ReportText></>}</dd>}
        </div>;
      })}
    </dl>
    <p className="report-note">{text('scoreDisclaimer')}</p>
  </div>;
}

export default function AuditCharts({ report, detailed }: { report: DeepAnalysisResult; detailed: boolean }) {
  const language = report.meta.reportLanguage;
  const text = (key: string) => getReportText(key, language);
  const grades = [
    ...report.keyFindings.map(item => item.evidenceGrade),
    ...report.supportingEvidence.map(item => item.evidenceGrade),
    ...report.informationGaps.map(item => item.currentEvidenceGrade),
  ];
  const counts = ['A', 'B', 'C', 'D', 'E'].map(grade => grades.filter(item => item === grade).length);
  const total = counts.reduce((sum, count) => sum + count, 0);
  const dimensions = [
    ['beneficiaries', report.stakeholderRelations.filter(item => item.possibleBenefit).length, 'report-stakeholders'],
    ['costBearers', report.stakeholderRelations.filter(item => item.possibleCost).length, 'report-stakeholders'],
    ['informationGaps', report.informationGaps.length, 'report-gaps'],
    ['alternativeExplanations', report.alternativeExplanations.length, 'report-alternatives'],
  ] as const;
  return <>
    <div className="report-chart-pair">
      <div>
        <h3>{text('chartCoreMetrics')} / 100</h3>
        <ScoreBars scores={report.scores} language={language} reasons={detailed ? report.scoreReasons || {} : undefined} />
      </div>
      {total > 0 && <figure>
        <figcaption>{text('chartEvidenceDistribution')}</figcaption>
        <div className="report-grade-plot">
          {counts.map((count, index) => <div key={index}>
            <strong>{count}</strong>
            <svg aria-hidden="true" viewBox="0 0 24 100" preserveAspectRatio="none">
              <rect y={100 - count * 100 / total} width="24" height={count * 100 / total} fill="var(--color-primary)" />
            </svg>
            <span>{'ABCDE'[index]}</span>
          </div>)}
        </div>
        <p className="report-note">{text('gradeScope')} · {text('chartEvidenceNote')}</p>
      </figure>}
    </div>
    {detailed && <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-xs">
      {dimensions.map(([label, value, id]) => value > 0 && <a key={label} href={'#' + id} className="text-[var(--color-link)] underline underline-offset-2">
        {text(label).replace(/^\d+[.．、]\s*/u, '')} · {value}
      </a>)}
    </div>}
  </>;
}
