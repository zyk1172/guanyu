import { z } from 'zod';
import { evidenceUrl, normalizeEvidenceReferences } from './report-evidence';
import type { WebSearchSource } from './search';

const nodeSchema = z.object({
  date: z.string(),
  title: z.string().trim().min(1).max(140),
  summary: z.string().trim().min(1).max(500),
  status: z.enum(['reported', 'official', 'disputed']),
  sources: z.array(z.object({ url: z.string(), evidenceQuote: z.string() })).max(4),
});

export type TimelineSource = { url: string; title: string; publishedAt?: string };
export type TimelineNode = Pick<z.infer<typeof nodeSchema>, 'date' | 'title' | 'summary' | 'status'> & { sources: TimelineSource[] };
export type ReportTimeline = { asOf: string; entries: TimelineNode[]; status: 'available' | 'insufficient' | 'unavailable' };

function validDate(value: string) {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?$/.test(value)) return '';
  const iso = value.length === 7 ? value + '-01' : value;
  const date = new Date(iso + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(iso) ? value : '';
}

export function normalizeReportTimeline(input: unknown, observedSources: WebSearchSource[], asOf: string, enabled: boolean): ReportTimeline | undefined {
  if (input === null) return undefined;
  const sources = new Map<string, WebSearchSource[]>();
  for (const source of observedSources) {
    const url = evidenceUrl(source.url);
    if (!url) continue;
    const candidates = sources.get(url) ?? [];
    candidates.push(source);
    sources.set(url, candidates);
  }
  const entries: TimelineNode[] = [];
  const seen = new Set<string>();
  const raw = Array.isArray(input) ? input.slice(0, 12) : [];
  for (const item of raw) {
    const parsed = nodeSchema.safeParse(item);
    if (!parsed.success) continue;
    const { date, title, summary, status, sources: refs } = parsed.data;
    const key = date + ':' + title;
    if (!validDate(date) || date > asOf.slice(0, date.length) || seen.has(key)) continue;
    const linked = new Map<string, TimelineSource>();
    for (const ref of refs) {
      const url = evidenceUrl(ref.url);
      if (!url) continue;
      const source = sources.get(url)?.find(candidate =>
        normalizeEvidenceReferences({ originalQuote: ref.evidenceQuote }, candidate.snippet || '', []).originalQuote,
      );
      if (!source) continue;
      const publishedAt = source.publishedAt && validDate(source.publishedAt.slice(0, 10));
      linked.set(url, { url, title: source.title?.trim() || new URL(url).hostname, ...(publishedAt ? { publishedAt } : {}) });
    }
    if (!linked.size || (status === 'disputed' && linked.size < 2)) continue;
    entries.push({ date, title, summary, status, sources: [...linked.values()] });
    seen.add(key);
  }
  entries.sort((a, b) => a.date.localeCompare(b.date));
  return { asOf, entries, status: entries.length ? 'available' : enabled ? 'insufficient' : 'unavailable' };
}
