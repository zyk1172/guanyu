import { readFile } from 'node:fs/promises';
import path from 'node:path';
import subsetFont from 'subset-font';
import { coverSize, firstLineIndent, titleLines } from './report-title-page';
import {
  AlignmentType, Bookmark, BorderStyle, Document, ExternalHyperlink, Footer, Header, TableOfContents, HeadingLevel, ImageRun, InternalHyperlink,
  PageNumber, Packer, Paragraph, ShadingType, Table, TableCell, TableLayoutType, TableRow,
  TextRun, VerticalAlign, WidthType,
} from 'docx';
import sharp from 'sharp';
import { buildReportExport, buildReportOutline, exportEntryBody, type ExportAudit, type ExportBar, type ExportEntry, type ExportLink, type ExportOptions, type ReportExport } from './report-export-content';
import { getReportEmphasisRuns } from './report-emphasis';

export type AuditForWord = ExportAudit;

const CONTENT_WIDTH = 9746;
const INK = '161B20';
const MUTED = '4B5563';
const ACCENT = '196960';
const TRACK = 'E6EFED';

function eastAsia(text: string, language: string) {
  if (/[\uac00-\ud7af]/u.test(text) || language === 'ko-KR') return 'Noto Sans KR';
  if (/[\u3040-\u30ff]/u.test(text) || language === 'ja-JP') return 'Noto Sans JP';
  return language === 'zh-TW' ? 'Noto Sans TC' : 'Noto Sans SC';
}

// Subset only on the server, from bundled OFL fonts. Full CJK files would
// otherwise add tens of megabytes to each cached document.
async function documentFonts(report: ReportExport) {
  const korean = report.language === 'ko-KR';
  const sans = korean ? 'Noto Sans KR' : 'Noto Sans SC';
  const serif = korean ? sans : 'Noto Serif SC';
  const subset = async (name: string, weight: string, text: string) => {
    const file = name.replaceAll(' ', '') + '-' + weight + '.ttf';
    const bytes = await readFile(path.join(process.cwd(), 'public', 'fonts', file));
    return subsetFont(bytes, [...new Set(text)].join(''));
  };
  const characters = JSON.stringify(report) + 'Guanyu 观隅 · 0123456789.[]/';
  const fonts = [{
    name: sans,
    data: await subset(sans, 'Regular', characters),
    bold: await subset(sans, 'Bold', characters),
  }];
  if (!korean) {
    const title = await subset(serif, 'SemiBold', report.title);
    fonts.push({ name: serif, data: title, bold: Buffer.from(title) });
  }
  return { fonts, sans, serif };
}

export async function renderWordExport(report: ReportExport, photo?: Buffer) {
  const outline = buildReportOutline(report);
  const { fonts, sans, serif } = await documentFonts(report);
  const font = (text = '') => ({
    ascii: sans,
    hAnsi: sans,
    eastAsia: /[\uac00-\ud7af]/u.test(text) ? eastAsia(text, report.language) : sans,
    hint: /^(zh|ja|ko)-/.test(report.language) ? 'eastAsia' : undefined,
  });
  const run = (text: string, options: { bold?: boolean; color?: string; size?: number; break?: number; linked?: boolean } = {}) => {
    const { linked, ...style } = options;
    return new TextRun({ text, font: font(text), color: style.color ?? INK, underline: linked ? { type: 'single' } : undefined, ...style });
  };
  const link = ({ href, label }: ExportLink) => new ExternalHyperlink({
    link: href, children: [run(label, { linked: true, color: ACCENT })],
  });
  const links = (entries: ExportLink[]) => entries.flatMap((entry, i) => [
    ...(i ? [run(' · ', { color: MUTED })] : []),
    link(entry),
  ]);
  const heading = (title: string, sectionId?: string) => new Paragraph({
    heading: sectionId ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2,
    keepNext: true,
    spacing: { before: sectionId ? 340 : 180, after: 150, line: 320 },
    children: sectionId
      ? [new Bookmark({ id: sectionId, children: [run(title, { bold: true, size: 30 })] })]
      : [run(title, { bold: true, size: 23 })],
  });
  const paragraphs = (value: string, options: { muted?: boolean; raw?: boolean; quote?: boolean; story?: boolean } = {}) => value.split(/\n\s*\n/).filter(Boolean).map(block => new Paragraph({
    spacing: { after: options.story ? 190 : options.muted ? 100 : 145, line: options.story ? 370 : 355 },
    indent: options.quote ? { left: 280 } : !options.muted
      ? { firstLine: firstLineIndent(options.story ? 12 : 11, report.language) * 20 }
      : undefined,
    children: block.split('\n').flatMap((line, i) => {
      const runs = options.raw ? [{ text: line, bold: false }] : getReportEmphasisRuns(line, report.emphasisPhrases);
      return runs.map((part, j) => run(part.text, { bold: part.bold, color: options.muted ? MUTED : INK, size: options.story ? 24 : options.muted ? 19 : 22, break: i && j === 0 ? 1 : undefined }));
    }),
  }));
  function entry(item: ExportEntry, reference = false, story = false) {
    const sourceLinks = item.links ?? [];
    if (reference) {
      return [new Paragraph({
        spacing: { after: 135, line: 310 },
        children: [
          ...links(sourceLinks.map(source => ({ ...source, label: `[${source.label}] ${item.heading || source.href}` }))),
          ...(item.detail ? [run(` · ${item.detail}`, { color: MUTED, size: 18 })] : []),
        ],
      })];
    }
    return [
      ...(item.heading ? [heading(item.heading)] : []),
      ...paragraphs(exportEntryBody(item), { raw: item.verbatim, story }),
      ...(item.detail || sourceLinks.length ? [new Paragraph({
        spacing: { after: 90, line: 258 },
        children: [
          ...(item.detail ? [run(item.detail, { color: MUTED, size: 18 })] : []),
          ...(item.detail && sourceLinks.length ? [run(' · ', { size: 18 })] : []),
          ...links(sourceLinks.map(source => ({ ...source, label: `[${source.label}]` }))),
        ],
      })] : []),
      ...paragraphs(item.quote || '', { raw: true, muted: true, quote: true }),
    ];
  }
  async function chart(rows: ExportBar[], limit: number, columns: [string, string]) {
    const widths = [3446, 5100, 1200];
    const cell = (contents: Array<TextRun | ImageRun>, width: number, header = false) => new TableCell({
      width: { size: width, type: WidthType.DXA },
      verticalAlign: VerticalAlign.CENTER,
      margins: { top: 42, bottom: 42, left: 84, right: 84 },
      shading: header ? { type: ShadingType.CLEAR, fill: TRACK } : undefined,
      children: [new Paragraph({ spacing: { after: 0, line: 247 }, children: contents })],
    });
    const body = await Promise.all(rows.map(async row => {
      const width = Math.round(row.value / limit * 420);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="16"><rect width="420" height="16" fill="#${TRACK}"/><rect width="${width}" height="16" fill="#${ACCENT}"/></svg>`;
      const data = await sharp(Buffer.from(svg)).png().toBuffer();
      return new TableRow({ cantSplit: true, children: [
        cell([run(row.label, { size: 19 })], widths[0]),
        cell([new ImageRun({ type: 'png', data, transformation: { width: 210, height: 8 } })], widths[1]),
        cell([run(String(row.value), { size: 19, bold: true })], widths[2]),
      ] });
    }));
    return new Table({
      width: { size: CONTENT_WIDTH, type: WidthType.DXA }, columnWidths: widths, layout: TableLayoutType.FIXED,
      borders: { insideHorizontal: { style: BorderStyle.SINGLE, color: TRACK, size: 3 } },
      rows: [new TableRow({ tableHeader: true, cantSplit: true, children: [
        cell([run(columns[0], { size: 19, bold: true })], widths[0]),
        cell([], widths[1]),
        cell([run(columns[1], { size: 19, bold: true })], widths[2]),
      ] }), ...body],
    });
  }

  const measures = report.metrics.length ? [
    await chart(report.metrics, 100, [report.columns.metric, `${report.columns.score}/100`]),
    ...report.metrics.flatMap(item => item.reason ? paragraphs(`${item.label} · ${item.reason}`, { muted: true }) : []),
    ...paragraphs(report.metricsNote, { muted: true }),
  ] : [];
  const grades = report.grades.length ? [
    await chart(report.grades, Math.max(...report.grades.map(grade => grade.value)), [report.columns.grade, report.columns.count]),
    ...paragraphs(report.gradesNote, { muted: true }),
  ] : [];

  const reportNotes = [
    ...paragraphs(report.metadata, { muted: true, raw: true }),
    ...paragraphs(report.disclaimer, { muted: true, raw: true }),
  ];
  const photoBlock: Paragraph[] = [];
  if (photo) {
    const { width, height } = await sharp(photo).metadata();
    const scale = Math.min(540 / width, 280 / height);
    photoBlock.push(
      new Paragraph({
        alignment: AlignmentType.CENTER, keepNext: true, keepLines: true,
        children: [new ImageRun({ type: 'jpg', data: photo, transformation: {
          width: Math.round(width * scale), height: Math.round(height * scale),
        } })],
      }),
      new Paragraph({ alignment: AlignmentType.CENTER, keepLines: true, spacing: { before: 80, after: 200 },
        children: [run(report.caption, { size: 18, color: MUTED })] }),
    );
  }
  const page = { size: { width: 11906, height: 16838 }, margin: { top: 1320, right: 1080, bottom: 1280, left: 1080 } };
  const coverFont = { ascii: serif, hAnsi: serif, eastAsia: serif };
  const longTitle = coverSize(report.title) < 23;
  const showArticle = report.reading.entries.length || photo;
  const chapters = showArticle ? [{ id: 'article', title: report.reading.title }, ...outline] : outline;
  const labelWidth = report.language.startsWith('zh') ? 1680 : 2480;
  const fieldWidth = 3640;
  const metadataRows = [
    [report.sourceLabel, report.source],
    [report.dateLabel, report.publicationDate],
  ].map(([label, value]) => new TableRow({
    cantSplit: true,
    children: [
      new TableCell({
        verticalAlign: VerticalAlign.TOP,
        width: { size: labelWidth, type: WidthType.DXA },
        margins: { left: 0, right: 160 },
        children: [new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 140 },
          children: [run(label, { size: 23 })] })],
      }),
      new TableCell({
        verticalAlign: VerticalAlign.TOP,
        width: { size: fieldWidth, type: WidthType.DXA },
        margins: { left: 160, right: 0 },
        children: [new Paragraph({ spacing: { after: 140 },
          children: [run(value, { size: 23 })] })],
      }),
    ],
  }));
  const noBorder = { style: BorderStyle.NONE };
  const doc = new Document({
    title: report.title,
    fonts,
    features: { updateFields: true },
    styles: {
      default: { document: { run: { font: font(), size: 22, color: INK, language: { value: report.language, eastAsia: report.language } } } },
      paragraphStyles: [
        { id: 'Title', name: 'Title', basedOn: 'Normal', next: 'Normal' },
        { id: 'Subtitle', name: 'Subtitle', basedOn: 'Normal', next: 'Normal' },
      ],
    },
    sections: [{
      properties: { page },
      children: [
        new Paragraph({ style: 'Subtitle', alignment: AlignmentType.CENTER, spacing: { before: 1400, after: longTitle ? 1280 : 2980 },
          children: [run(report.subtitle, { size: 26, color: MUTED })] }),
        new Paragraph({ style: 'Title', alignment: AlignmentType.CENTER,
          spacing: { line: 320, after: longTitle ? 1150 : 2140 },
          children: titleLines(report.title).map((text, index) => new TextRun({
            text, font: coverFont, size: coverSize(report.title) * 2, color: INK, bold: true, break: index || undefined,
          })),
        }),
        new Paragraph({
          indent: { left: 2500, right: 2500 },
          border: { bottom: { style: BorderStyle.SINGLE, size: 5, space: 2, color: MUTED } },
          spacing: { after: 350, line: 20 },
          children: [],
        }),
        new Table({
          alignment: AlignmentType.CENTER,
          width: { size: labelWidth + fieldWidth, type: WidthType.DXA },
          columnWidths: [labelWidth, fieldWidth],
          layout: TableLayoutType.FIXED,
          borders: { top: noBorder, bottom: noBorder, left: noBorder, right: noBorder, insideHorizontal: noBorder, insideVertical: noBorder },
          rows: metadataRows,
        }),
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: longTitle ? 1600 : 3440 },
          children: [run('Guanyu 观隅', { size: 26, bold: true })] }),
      ],
    }, {
      properties: { page: { ...page, pageNumbers: { start: 1 } } },
      headers: { default: new Header({ children: [new Paragraph({
        children: [run('Guanyu 观隅    /    ' + report.subtitle, { size: 17, color: MUTED })],
      })] }) },
      footers: { default: new Footer({ children: [new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [new TextRun({ children: [PageNumber.CURRENT], size: 18, color: MUTED })],
      })] }) },
      children: [
        ...(chapters.length ? [
          new Paragraph({ keepNext: true, spacing: { after: 260 }, children: [run(report.contentsTitle, { size: 32, bold: true })] }),
          new TableOfContents(report.contentsTitle, {
            hyperlink: true, headingStyleRange: '1-1', beginDirty: false,
            contentChildren: chapters.map(item => new Paragraph({
              keepLines: true, spacing: { after: 95, line: 285 },
              children: [new InternalHyperlink({ anchor: item.id, children: [run(item.title, { color: ACCENT })] })],
            })),
          }),
        ] : []),
        new Paragraph({ pageBreakBefore: Boolean(chapters.length), keepNext: true, spacing: { after: 110 },
          children: [run(report.grade, { size: 26, bold: true, color: ACCENT })] }),
        ...paragraphs(report.reason),
        ...(report.original ? [new Paragraph({ children: [link(report.original)] })] : []),
        ...(showArticle ? [
          heading(report.reading.title, 'article'),
          ...photoBlock,
          ...report.reading.entries.flatMap(row => entry(row, false, true)),
        ] : []),
        ...outline.flatMap(item => [
          ...(item.kind === 'appendix' ? reportNotes : []),
          heading(item.title, item.id),
          ...(item.kind === 'metrics' ? measures : item.kind === 'grades' ? grades : item.entries.flatMap(row => entry(row, item.kind === 'references'))),
        ]),
        ...(report.appendix ? [] : reportNotes),
      ],
    }],
  });
  return Packer.toBuffer(doc);
}

export function renderProfessionalWord(audit: AuditForWord, options?: ExportOptions) {
  return renderWordExport(buildReportExport(audit, options));
}
