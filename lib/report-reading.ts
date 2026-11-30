import { evidenceUrl, normalizeEvidenceReferences } from './report-evidence';

type ReportRecord = Record<string, unknown>;

export type ReaderArticle = {
  headline: string;
  paragraphs: { text: string; findings: number[] }[];
};

export type ReadingSource = {
  url: string;
  title: string;
  kind?: 'page' | 'search';
  excerpt?: string;
  page?: string;
};

export type ReportReading = {
  headline: string;
  originalUrl?: string;
  paragraphs: {
    text: string;
    evidence: { finding: string; originalQuote?: string; sources: ReadingSource[] }[];
  }[];
};

function record(value: unknown): ReportRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ReportRecord : {};
}

function text(value: unknown) {
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
}

function records(value: unknown) {
  return Array.isArray(value) ? value.map(record) : [];
}

function findingsFor(report: ReportRecord) {
  return records(report.keyFindings ?? report.key_findings ?? report.mainNarrativeIssues).slice(0, 3);
}

function summaryFor(report: ReportRecord) {
  return text(report.newsSummary ?? report.news_summary ?? report.originalReading);
}

function findingText(finding: ReportRecord) {
  return text(finding.content ?? finding.detail);
}

function numberTokens(value: string) {
  return value.normalize('NFKC').match(/\d+(?:[.,:/–-]\d+)*(?:\s*%)?/gu)?.map(token => token.replace(/\s+/gu, '')) ?? [];
}

function hasGroundedNumbers(value: string, material: string) {
  const provided = new Set(numberTokens(material));
  return numberTokens(value).every(token => provided.has(token));
}

function articleText(value: unknown, max: number) {
  const clean = text(value);
  return clean.length <= max && !/https?:\/\/|www\.|<[^>]+>/iu.test(clean) ? clean : '';
}

function copiesOriginal(value: string, original: string) {
  if (!original) return false;
  const quoted = [...value.matchAll(/“([^”]+)”|「([^」]+)」|"([^"]+)"/gu)]
    .map(match => (match[1] ?? match[2] ?? match[3]).trim());
  const sentences = value.split(/[。！？!?]|\.\s+/u).map(sentence => sentence.trim());
  return quoted.some(quote => quote.length >= 8 && original.includes(quote))
    || sentences.some(sentence => sentence.length >= 45 && original.includes(sentence));
}

// Reader prose is optional. Discard an invalid draft without affecting the saved analysis.
export function normalizeReaderArticle(value: unknown, rawReport: unknown, originalContent = ''): ReaderArticle | undefined {
  const draft = record(value);
  const headline = articleText(draft.headline, 160);
  if (!headline || !Array.isArray(draft.paragraphs) || draft.paragraphs.length < 3 || draft.paragraphs.length > 5) return;

  const report = record(rawReport);
  const findings = findingsFor(report);
  const summary = summaryFor(report);
  const original = text(originalContent);
  const paragraphs: ReaderArticle['paragraphs'] = [];
  const referenced = new Set<number>();
  for (const rawParagraph of draft.paragraphs) {
    const paragraph = record(rawParagraph);
    const body = articleText(paragraph.text, 1400);
    const numbers: unknown[] = Array.isArray(paragraph.findings) ? paragraph.findings : [];
    if (!body || !Array.isArray(paragraph.findings) || numbers.length > 2 || copiesOriginal(body, original)) return;
    const references: number[] = [];
    for (const number of numbers) {
      if (typeof number !== 'number' || !Number.isInteger(number) || number < 1 || number > findings.length) return;
      if (!findingText(findings[number - 1])) return;
      references.push(number);
      referenced.add(number);
    }
    const material = [summary, ...references.flatMap(number => {
      const finding = findings[number - 1];
      return [text(finding.title), findingText(finding)];
    })].join(' ');
    if (!hasGroundedNumbers(body, material)) return;
    paragraphs.push({ text: body, findings: [...new Set(references)] });
  }

  const headlineMaterial = [summary, ...[...referenced].flatMap(number => {
    const finding = findings[number - 1];
    return [text(finding.title), findingText(finding)];
  })].join(' ');
  if (referenced.size < 1 || referenced.size > 2 || copiesOriginal(headline, original)
    || !hasGroundedNumbers(headline, headlineMaterial)) return;

  return { headline, paragraphs };
}

function sourceKey(value: unknown) {
  const href = evidenceUrl(value);
  if (!href) return null;
  const url = new URL(href);
  url.pathname = url.pathname.replace(/\/$/u, '');
  return url.href;
}

export function buildReportReading(rawReport: unknown, article: { title: string; summary?: string; originalContent?: string }): ReportReading {
  const report = record(rawReport);
  const findings = findingsFor(report);
  const original = article.originalContent ?? '';
  const draft = normalizeReaderArticle(report.readerArticle, report, original);
  const online = record(report.onlineVerification ?? report.online_verification ?? report.web_verification);
  const sources = new Map<string, ReadingSource>();
  for (const source of [
    ...records(online.verifiedSources ?? online.verified_sources),
    ...records(online.backgroundSources ?? online.background_sources),
    ...records(online.pendingLeads ?? online.pending_leads ?? online.leads_to_verify),
  ]) {
    const key = sourceKey(source.url);
    if (!key || sources.has(key)) continue;
    const link = new URL(source.url as string);
    const savedPage = text(source.sourcePage);
    const page = /^[1-9]\d{0,5}$/u.test(savedPage) ? savedPage : /^#page=([1-9]\d{0,5})$/u.exec(link.hash)?.[1];
    if (page) link.hash = 'page=' + page;
    const kind = source.retrievedAs === 'page' || source.retrievedAs === 'search' ? source.retrievedAs : undefined;
    sources.set(key, {
      url: link.href,
      title: text(source.title) || link.hostname,
      kind,
      excerpt: kind === 'page' ? text(source.excerpt) || undefined : undefined,
      page,
    });
  }

  const paragraphs = draft?.paragraphs ?? [];
  if (!draft) {
    const add = (body: string, references: number[] = []) => {
      if (!body) return;
      const previous = paragraphs.find(paragraph => paragraph.text === body);
      if (previous) {
        previous.findings = [...new Set([...previous.findings, ...references])];
      } else {
        paragraphs.push({ text: body, findings: references });
      }
    };
    add(summaryFor(report) || text(article.summary));
    for (const [index, finding] of findings.slice(0, 2).entries()) {
      add(findingText(finding), [index + 1]);
    }
    add(text(report.oneSentenceConclusion ?? report.one_sentence_conclusion ?? report.oneSentenceJudgment ?? report.quickConclusion));
  }

  const availableSources = [...sources.keys()].map(url => ({ url }));
  const meta = record(report.meta);
  return {
    originalUrl: evidenceUrl(meta.sourceUrl ?? meta.source_url ?? report.sourceUrl ?? report.source_url) ?? undefined,
    headline: draft?.headline || text(findings.find(finding => findingText(finding))?.title) || article.title,
    paragraphs: paragraphs.map(paragraph => ({
      text: paragraph.text,
      evidence: paragraph.findings.map(number => {
        const finding = findings[number - 1];
        const references = normalizeEvidenceReferences({
          originalQuote: finding.originalQuote,
          sourceUrls: Array.isArray(finding.sourceUrls) ? finding.sourceUrls.map(sourceKey) : [],
        }, original, availableSources);
        return {
          finding: text(finding.title),
          originalQuote: references.originalQuote,
          sources: references.sourceUrls.flatMap(href => {
            const source = sources.get(href);
            return source ? [source] : [];
          }),
        };
      }),
    })),
  };
}
