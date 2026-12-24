import { ChevronDown, ChevronUp } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { getReportText } from '@/lib/report-display-core.mjs';
import { Button } from './ui/controls';

export function DetailButton({ language, label, expanded, controls, toggle }: {
  language: string; label: string; expanded: boolean; controls: string; toggle: () => void;
}) {
  const Icon = expanded ? ChevronUp : ChevronDown;
  return <Button aria-expanded={expanded} aria-controls={controls} onClick={toggle}>
    <Icon aria-hidden="true" />
    {getReportText(expanded ? 'hideDetail' : 'showDetail', language)}{language.startsWith('zh') ? '' : ' '}{label}
  </Button>;
}

export function ReportDisclosure({ language, label, children }: { language: string; label: string; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return <div className="mt-3">
    <DetailButton language={language} label={label} expanded={expanded} controls={id} toggle={() => setExpanded(!expanded)} />
    <div id={id} hidden={!expanded} className="mt-3">{children}</div>
  </div>;
}
