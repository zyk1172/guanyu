import { coverSize, firstLineIndent, titleLines } from './report-title-page';
import sharp from 'sharp';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { buildReportExport, buildReportOutline, exportEntryBody, type ExportAudit, type ExportBar, type ExportEntry, type ExportOptions, type ReportExport } from './report-export-content';
import { getReportEmphasisRuns } from './report-emphasis';

const PAGE = { width: 595.28, height: 841.89, left: 61, right: 61, top: 64, bottom: 60 };
const WIDTH = PAGE.width - PAGE.left - PAGE.right;
const INK = '#161b20';
const MUTED = '#4b5563';
const ACCENT = '#196960';
const TRACK = '#e6efed';

export async function renderPdfExport(report: ReportExport, photo?: Buffer): Promise<Buffer> {
  const outline = buildReportOutline(report);
  const fonts = path.join(process.cwd(), 'public', 'fonts');
  const family = report.language === 'ko-KR' ? 'NotoSansKR' : 'NotoSansSC';
  const regular = path.join(fonts, `${family}-Regular.ttf`);
  const bold = path.join(fonts, `${family}-Bold.ttf`);
  const doc = new PDFDocument({
    font: regular,
    size: 'A4', bufferPages: true,
    margins: { top: PAGE.top, bottom: PAGE.bottom, left: PAGE.left, right: PAGE.right },
    info: { Title: report.title, CreationDate: report.createdAt },
  });
  doc.registerFont('Cover', report.language === 'ko-KR' ? bold : path.join(fonts, 'NotoSerifSC-SemiBold.ttf'));
  doc.registerFont('Report', regular);
  doc.registerFont('ReportBold', bold);
  const output = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  function font(size: number, color = INK, strong = false) {
    return doc.font(strong ? 'ReportBold' : 'Report').fillColor(color).fontSize(size);
  }
  function ensureSpace(height: number) {
    if (doc.y + height > PAGE.height - PAGE.bottom) doc.addPage();
  }
  function plain(value: string, size: number, color = INK, href?: string) {
    if (!value) return;
    font(size, color).text(value, PAGE.left, doc.y, { width: WIDTH, lineGap: 3.6, link: href, underline: !!href });
    doc.moveDown(0.24);
  }
  function prose(value: string, verbatim = false, size = 10, color = INK, inset = 0) {
    for (const block of value.split(/\n\s*\n/).filter(Boolean)) {
      doc.x = PAGE.left + inset;
      const runs = verbatim ? [{ text: block, bold: false }] : getReportEmphasisRuns(block, report.emphasisPhrases);
      runs.forEach((run, index) => font(size, color, run.bold).text(run.text, {
        width: WIDTH - inset, lineGap: 5, indent: inset ? 0 : firstLineIndent(size, report.language), continued: index < runs.length - 1,
      }));
      doc.moveDown(0.5);
    }
  }
  function heading(title: string, main = true, id?: string) {
    const size = main ? 16 : 12;
    font(size, INK, true);
    const height = doc.heightOfString(title, { width: WIDTH, lineGap: 2 });
    ensureSpace(Math.min(215, height + (main ? 46 : 34)));
    doc.y += main ? 14 : 7;
    if (id) {
      doc.addNamedDestination(id, 'XYZ', null, doc.y, null);
      doc.outline.addItem(title);
    }
    font(size, INK, true).text(title, PAGE.left, doc.y, { width: WIDTH, lineGap: 2 });
    doc.moveDown(0.24);
  }
  function row(item: ExportEntry, reference = false, isStory = false) {
    const links = item.links ?? [];
    if (reference) {
      const [link] = links;
      ensureSpace(33);
      if (link) plain(`[${link.label}] ${item.heading || link.href}`, 9.5, ACCENT, link.href);
      plain(item.detail || '', 8.6, MUTED);
      return;
    }
    if (item.heading) heading(item.heading, false);
    if (item.body) prose(exportEntryBody(item), item.verbatim, isStory ? 12 : 11);
    if (item.detail) plain(item.detail, 8.6, MUTED);
    if (links.length) {
      ensureSpace(18);
      links.forEach((link, index) => font(8.6, ACCENT).text(`[${link.label}]${index < links.length - 1 ? '  ' : ''}`, {
        width: WIDTH, underline: true, link: link.href, continued: index < links.length - 1,
      }));
      doc.moveDown(0.27);
    }
    if (item.quote) prose(item.quote, true, 9.4, MUTED, 14);
  }
  function chart(rows: ExportBar[], limit: number, suffix = '') {
    const labelWidth = 167, valueWidth = 52;
    const barWidth = WIDTH - labelWidth - valueWidth - 26;
    for (const bar of rows) {
      font(9.5);
      const height = Math.max(20, doc.heightOfString(bar.label, { width: labelWidth }) + 4);
      ensureSpace(height);
      const y = doc.y;
      font(9.5).text(bar.label, PAGE.left, y, { width: labelWidth });
      const x = PAGE.left + labelWidth + 9;
      doc.rect(x, y + 4, barWidth, 7).fill(TRACK);
      if (bar.value) doc.rect(x, y + 4, barWidth * bar.value / limit, 7).fill(ACCENT);
      font(9.5, INK, true).text(`${bar.value}${suffix}`, x + barWidth + 9, y, { width: valueWidth, lineBreak: false });
      doc.x = PAGE.left;
      doc.y = y + height;
    }
  }

  const centered = { width: WIDTH, align: 'center' as const, lineGap: 6 };
  font(13, MUTED).text(report.subtitle, PAGE.left, 116, centered);
  const title = titleLines(report.title).join('\n');
  let size = coverSize(title);
  doc.font('Cover').fillColor(INK).fontSize(size);
  while (doc.heightOfString(title, centered) > 300 && size > 9) doc.fontSize(--size);
  const titleHeight = doc.heightOfString(title, centered);
  doc.text(title, PAGE.left, 321 - titleHeight / 2, centered);
  doc.moveTo(238, 493).lineTo(357, 493).lineWidth(0.65).stroke(MUTED);
  const metadata = [[report.sourceLabel, report.source], [report.dateLabel, report.publicationDate]];
  font(11, MUTED);
  const labelWidth = Math.max(...metadata.map(([label]) => doc.widthOfString(label)));
  const valueWidth = Math.min(WIDTH - labelWidth - 30, Math.max(115, ...metadata.map(([, value]) => doc.widthOfString(value))));
  const labelX = (PAGE.width - labelWidth - 24 - valueWidth) / 2;
  const valueX = labelX + labelWidth + 24;
  let metadataY = 534;
  for (const [label, value] of metadata) {
    doc.text(label, labelX, metadataY, { width: labelWidth + 2, align: 'center' });
    doc.text(value, valueX, metadataY, { width: valueWidth, lineGap: 3 });
    metadataY = doc.y + 10;
  }
  font(13, INK, true).text('Guanyu 观隅', PAGE.left, 716, centered);
  doc.addPage();
  const chapters = report.reading.entries.length || photo
    ? [{ id: 'article', title: report.reading.title }, ...outline] : outline;
  if (chapters.length) heading(report.contentsTitle);
  const tocWidth = WIDTH - 34;
  const tocRows = chapters.map(item => {
    const options = { width: tocWidth, lineGap: 1.6 };
    const height = font(10, ACCENT).heightOfString(item.title, options);
    ensureSpace(height + 6);
    const y = doc.y;
    const page = doc.bufferedPageRange().count - 1;
    font(10, ACCENT).text(item.title, PAGE.left, y, options);
    doc.goTo(PAGE.left, y, WIDTH, height, item.id);
    doc.y = y + height + 5;
    return { page, y, id: item.id, destination: 0 };
  });
  function reportNotes() {
    doc.moveDown(0.45);
    plain(report.metadata, 8.4, MUTED);
    plain(report.disclaimer, 8.1, MUTED);
  }
  function chapter(id: string, title: string) {
    heading(title, true, id);
    const toc = tocRows.find(row => row.id === id)!;
    toc.destination = doc.bufferedPageRange().count - 1;
  }
  if (chapters.length) doc.addPage();
  font(13, ACCENT, true).text(report.grade, PAGE.left, doc.y, { width: WIDTH });
  doc.moveDown(0.25);
  prose(report.reason, false, 11);
  if (report.original) plain(report.original.label, 9.5, ACCENT, report.original.href);
  if (report.reading.entries.length || photo) {
    chapter('article', report.reading.title);
    if (photo) {
      const { width, height } = await sharp(photo).metadata();
      const scale = Math.min(WIDTH / width, 205 / height);
      const caption = font(9, MUTED).heightOfString(report.caption, { width: WIDTH });
      ensureSpace(height * scale + caption + 25);
      const y = doc.y;
      doc.image(photo, (PAGE.width - width * scale) / 2, y, { width: width * scale });
      font(9, MUTED).text(report.caption, PAGE.left, y + height * scale + 6, { width: WIDTH, align: 'center' });
      doc.moveDown(0.8);
    }
    report.reading.entries.forEach(entry => row(entry, false, true));
  }
  for (const item of outline) {
    if (item.kind === 'appendix') reportNotes();
    chapter(item.id, item.title);
    if (item.kind === 'metrics') {
      chart(report.metrics, 100, '/100');
      for (const metric of report.metrics) {
        if (metric.reason) prose(`${metric.label} · ${metric.reason}`, false, 8.8, MUTED);
      }
      plain(report.metricsNote, 8.6, MUTED);
    } else if (item.kind === 'grades') {
      chart(report.grades, Math.max(...report.grades.map(grade => grade.value)));
      plain(report.gradesNote, 8.6, MUTED);
    } else {
      item.entries.forEach(entry => row(entry, item.kind === 'references'));
    }
  }
  if (!report.appendix) reportNotes();
  for (const row of tocRows) {
    doc.switchToPage(row.page);
    font(9.5, MUTED).text(String(row.destination), PAGE.left + tocWidth, row.y, { width: 34, align: 'right' });
  }

  const pages = doc.bufferedPageRange();
  for (let i = pages.start + 1; i < pages.start + pages.count; i++) {
    doc.switchToPage(i);
    // Footer text lies below the normal flow boundary.
    const bottomMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    font(8.5, MUTED).text('Guanyu 观隅    /    ' + report.subtitle, PAGE.left, 28, { width: WIDTH, lineBreak: false });
    doc.moveTo(PAGE.left, 46).lineTo(PAGE.width - PAGE.right, 46).lineWidth(0.4).stroke(TRACK);
    font(8.5, MUTED).text(String(i), PAGE.left, PAGE.height - 33, { width: WIDTH, align: 'center', lineBreak: false });
    doc.page.margins.bottom = bottomMargin;
  }
  doc.end();
  return output;
}

export function renderProfessionalPdf(audit: ExportAudit, options?: ExportOptions) {
  return renderPdfExport(buildReportExport(audit, options));
}
