import sharp from 'sharp';
import { ensureAuditImage } from '../lib/audit-image';
import { GET as getImage } from '../app/api/audits/[id]/image/route';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { NextRequest } from 'next/server';
import { encode } from 'next-auth/jwt';
import { PDFDocument, PDFName } from 'pdf-lib';
import { strFromU8, unzipSync } from 'fflate';
import { prisma } from '../lib/prisma';
import { getDemoReport } from '../lib/demo-report';
import { GET, POST } from '../app/api/audits/[id]/export/route';

const users: string[] = [];
try {
  const owner = await prisma.user.create({ data: { email: `export-emphasis-${crypto.randomUUID()}@example.test`, password: '!local-smoke-no-password-login!', creditBalance: 3, creditBalanceCents: 300, creditBalanceAmount: 3 } });
  users.push(owner.id);
  const other = await prisma.user.create({ data: { email: `export-other-${crypto.randomUUID()}@example.test`, password: '!local-smoke-no-password-login!', creditBalance: 1, creditBalanceCents: 100, creditBalanceAmount: 1 } });
  users.push(other.id);
  const demo = getDemoReport();
  const original = `${demo.originalContent}\nLoading...\nhide caption\n原文保留**字面星号**和链接 https://source.example/a?x=1&y=2`;
  const originalQuote = demo.report.keyFindings[0].originalQuote!;
  const report = {
    ...demo.report,
    keyFindings: demo.report.keyFindings.map(finding => ({
      ...finding, sourceUrls: ['https://evidence.example/survey.pdf#page=5', 'https://evidence.example/lead'],
    })),
    onlineVerification: {
      ...demo.report.onlineVerification,
      verifiedSources: [
        { title: '模拟图书馆问卷', url: 'https://evidence.example/survey.pdf#page=5', retrievedAs: 'page', excerpt: '试点问卷不覆盖所有居民。' },
        { title: '模拟检索线索', url: 'https://evidence.example/lead', retrievedAs: 'search', excerpt: '仅检索摘要不应显示成原文。' },
      ],
    },
  };
  const audit = await prisma.audit.create({ data: { userId: owner.id, title: '【虚构材料】导出重点格式验证', source: 'Local fictional fixture', publishedAt: '', originalContent: original, newsSummary: demo.report.newsSummary, completionMarkdown: '历史补全内容不可见', auditResultJson: JSON.stringify({ ...report, completionMarkdown: '旧字段补全不可见' }), modelName: 'local-static-fixture', reasoningDepth: 'medium', analysisMode: 'deep', reportLanguage: 'zh-CN', reportVersion: 1 } });
  const base = new URL(process.env.NEXTAUTH_URL || 'http://localhost');
  const token = await encode({ secret: process.env.NEXTAUTH_SECRET!, token: { id: owner.id, sessionVersion: owner.sessionVersion } });
  const otherToken = await encode({ secret: process.env.NEXTAUTH_SECRET!, token: { id: other.id, sessionVersion: other.sessionVersion } });
  const cookieName = base.protocol === 'https:' ? '__Secure-next-auth.session-token' : 'next-auth.session-token';
  const ctx = { params: Promise.resolve({ id: audit.id }) };
  const request = (format: string, method = 'POST', auth = token, origin = base.origin, includeOriginal = false) => new NextRequest(new URL(`/api/audits/${audit.id}/export?format=${format}${includeOriginal ? '&original=1' : ''}`, base), { method, headers: { origin, cookie: `${cookieName}=${auth}`, 'content-type': 'application/json' }, ...(method === 'POST' ? { body: JSON.stringify({ format, includeOriginal }) } : {}) });
  const post = async (req: NextRequest) => { const response = await POST(req, ctx); assert.ok(response); return response; };
  const get = async (req: NextRequest) => { const response = await GET(req, ctx); assert.ok(response); return response; };
  const formats = ['PDF', 'WORD', 'MARKDOWN'] as const;
  const versions = { PDF: '14', WORD: '10', MARKDOWN: '8' };
  const oldVersions = { PDF: '13', WORD: '9', MARKDOWN: '7' };

  const concurrent = await Promise.all([
    post(request('WORD')),
    post(request('WORD', 'POST', token, base.origin, true)),
  ]);
  assert.ok(concurrent.every(response => response.status === 200));
  const variants = await Promise.all(concurrent.map(response => response.json()));
  assert.equal(variants.filter(item => item.charged).length, 1, 'concurrent variants are one purchase');
  assert.match(variants[1].downloadUrl, /original=1/);
  assert.equal(variants[0].filename, audit.title + '.docx');
  assert.equal(variants[1].filename, audit.title + ' - 含原文.docx');
  assert.equal((await get(request('WORD', 'GET', token, base.origin, true))).status, 200);

  for (const format of ['PDF', 'MARKDOWN']) {
    const response = await post(request(format));
    assert.equal(response.status, 200, `${format}: ${await response.clone().text()}`);
    assert.equal((await response.json()).charged, true);
  }
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).creditBalanceCents, 0);
  const ledger = await prisma.pointTransaction.findMany({ where: { userId: owner.id }, orderBy: { id: 'asc' } });
  assert.equal(ledger.length, 3);
  const where = { reportId: audit.id, includeOriginal: false };
  const originalReferences = new Map((await prisma.exportArtifact.findMany({ where })).map(row => [row.exportFormat, row.pointTransactionId]));
  assert.equal((await post(request('WORD', 'POST', otherToken))).status, 403);
  await prisma.reportFollowup.createMany({ data: [
    { id: crypto.randomUUID(), reportId: audit.id, reportVersion: 1, userId: owner.id, question: '这项核验材料是什么？', answer: '第一段。\n\n第二段：旧报告的**证据缺口**尚待核实。', sources: [
      { title: '图书馆问卷与延长开放时间｜模拟原始文件', url: 'https://evidence.example/one', kind: 'page' },
      { title: '翻译工具下载指南', url: 'https://evidence.example/unrelated', kind: 'snippet' },
    ] },
    { id: crypto.randomUUID(), reportId: audit.id, reportVersion: 1, userId: owner.id, question: '无效的历史追问', answer: '< | | DSML | | calls>' },
    { id: crypto.randomUUID(), reportId: audit.id, reportVersion: 1, userId: other.id, question: '他人的私有问题', answer: '他人的私有回答' },
    { id: crypto.randomUUID(), reportId: audit.id, reportVersion: 2, userId: owner.id, question: '其他报告版本问题', answer: '其他报告版本的回答' },
  ] });

  for (const format of formats) {
    const row = await prisma.exportArtifact.findUniqueOrThrow({ where: { userId_reportId_reportVersion_exportFormat_includeOriginal: { userId: owner.id, reportId: audit.id, reportVersion: 1, exportFormat: format, includeOriginal: false } } });
    await prisma.exportArtifact.update({ where: { id: row.id }, data: { downloadFilename: 'stale-name.bin' } });
    const cachedResponse = await get(request(format, 'GET'));
    const extension = { PDF: '.pdf', WORD: '.docx', MARKDOWN: '.md' }[format];
    assert.equal(decodeURIComponent(cachedResponse.headers.get('Content-Disposition')!.split("UTF-8''")[1]), audit.title + extension);
    await prisma.exportArtifact.update({ where: { id: row.id }, data: { templateVersion: oldVersions[format] } });
    assert.equal((await get(request(format, 'GET'))).status, 404, 'stale template must be regenerated');
    const refreshed = await post(request(format));
    assert.equal(refreshed.status, 200);
    assert.equal((await refreshed.json()).charged, false, 'layout upgrades are free at zero balance');
    const current = await prisma.exportArtifact.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(current.templateVersion, versions[format]);
    assert.notEqual(current.snapshotHash, row.snapshotHash, 'completed follow-ups change the export snapshot');
    assert.equal(current.pointTransactionId, originalReferences.get(format));
    const download = await get(request(format, 'GET'));
    assert.equal(download.status, 200);
    const bytes = Buffer.from(await download.arrayBuffer());
    if (format === 'PDF') {
      assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
      assert.match(bytes.toString('latin1'), /NotoSansSC-Regular/);
      assert.match(bytes.toString('latin1'), /NotoSansSC-Bold/);
      assert.ok(bytes.toString('latin1').includes('https://evidence.example/survey.pdf#page=5'));
      const pdf = await PDFDocument.load(bytes);
      assert.ok(pdf.getPageCount() >= 3 && pdf.getPageCount() <= 9, 'cover, contents and flowing report');
      assert.ok(!pdf.getPage(0).node.Annots()?.size());
      assert.match(bytes.toString('latin1'), /NotoSerifSC/);
      assert.ok(pdf.catalog.has(PDFName.of('Outlines')));
      assert.ok(pdf.getPages().some(page => (page.node.Annots()?.size() || 0) >= 4), 'the contents links to the report chapters');
    }
    if (format === 'WORD') {
      const documentXml = unzipSync(bytes)['word/document.xml'];
      assert.ok(documentXml, 'the Word archive contains its document XML');
      const xml = strFromU8(documentXml);
      assert.ok(xml.indexOf(audit.title) < xml.indexOf('目录') && xml.indexOf('目录') < xml.indexOf('新闻解读'));
      assert.ok(xml.indexOf('[1]') > xml.indexOf('目录') && xml.indexOf('出处与证据') < xml.indexOf(originalQuote));
      assert.match(xml, /TOC /);
      assert.doesNotMatch(xml, /补全内容不可见|旧字段补全不可见|图片来源/);
      assert.doesNotMatch(xml.split('<w:sectPr')[0], /w:drawing/);
      assert.ok(xml.includes('试点问卷不覆盖所有居民。'));
      assert.ok(!xml.includes('仅检索摘要不应显示成原文。'));
      assert.match(xml, /w:anchor="section_1"/);
      assert.match(xml, /w:name="section_1"/);
      assert.match(xml, /w:val="Subtitle"/);
      const cover = xml.split('<w:sectPr')[0];
      assert.doesNotMatch(cover, /w:keepLines|w:numPr/);
      assert.match(cover, /<w:tbl>[\s\S]*原文来源[\s\S]*发表日期/);
      assert.match(xml, /w:firstLine="480"/);
      assert.match(xml, /w:val="Heading1"/);
      assert.match(xml, /w:val="Heading2"/);
    }
    if (format === 'MARKDOWN') {
      assert.ok(bytes.toString().includes('**'));
      const markdown = bytes.toString();
      assert.ok(markdown.startsWith('# ' + audit.title));
      assert.doesNotMatch(markdown, /补全内容不可见|旧字段补全不可见|图片来源|!\[/);
      const [story, details] = markdown.split('## 1. 出处与证据');
      assert.match(story, /## 新闻解读/);
      assert.match(story, /\[1\]/);
      assert.doesNotMatch(story, /^> /m);
      assert.ok(details, 'evidence is grouped below the article');
      assert.ok(details.includes(`> ${originalQuote}`));
      assert.match(details, /https:\/\/evidence\.example\/survey\.pdf#page=5/);
      assert.match(details, /> 试点问卷不覆盖所有居民。/);
      assert.doesNotMatch(details, /仅检索摘要不应显示成原文。/);
      assert.match(markdown, /## \d+\. 已完成追问/);
      assert.match(markdown, /这项核验材料是什么？/);
      assert.match(markdown, /第二段/);
      assert.match(markdown, /https:\/\/evidence\.example\/one/);
      assert.doesNotMatch(markdown, /evidence\.example\/unrelated/);
      assert.match(markdown, /核心指标与评分理由/);
      assert.match(markdown, /证据等级分布/);
      assert.doesNotMatch(markdown, /他们的私有|他人的私有|其他报告版本|无效的历史追问|DSML|附录：新闻原文|externally_verified|pending_verification/);
      const originalVariant = await post(request(format, 'POST', token, base.origin, true));
      assert.equal(originalVariant.status, 200);
      const { content, charged } = await originalVariant.json();
      assert.equal(charged, false);
      assert.match(content, /附录：新闻原文/);
      assert.doesNotMatch(content, /Loading\.\.\.|hide caption/);
      assert.ok(content.endsWith('原文保留**字面星号**和链接 https://source.example/a?x=1&y=2'));
    }
    assert.equal((await (await post(request(format))).json()).charged, false, 'subsequent cache hit is free');
  }
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).creditBalanceCents, 0);
  const publicImage = () => getImage(new NextRequest(new URL('/api/audits/' + audit.id + '/image', base)), ctx);
  const withSource = { ...audit, auditResultJson: JSON.stringify({ meta: { sourceUrl: 'https://publisher.example/private-article' } }) };
  let downloads = 0;
  const photo = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#448899' } }).jpeg().toBuffer();
  const fetchOnce = async () => { downloads++; return photo; };
  await Promise.all([ensureAuditImage(withSource, fetchOnce), ensureAuditImage(withSource, fetchOnce)]);
  assert.equal(downloads, 1, 'competing viewers share one download');
  assert.deepEqual(Buffer.from(await ensureAuditImage(withSource, fetchOnce) as Uint8Array), photo);
  assert.equal(downloads, 1);
  assert.equal((await publicImage()).status, 404);
  await prisma.audit.update({ where: { id: audit.id }, data: { isPublic: true, isSourcePublic: false } });
  const publicPhoto = await publicImage();
  assert.equal(publicPhoto.status, 200);
  assert.equal(publicPhoto.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(Buffer.from(await publicPhoto.arrayBuffer()), photo);
  await prisma.audit.update({ where: { id: audit.id }, data: { isPublic: false } });
  assert.equal((await publicImage()).status, 404, 'unpublishing revokes the same image URL');
  for (const format of ['WORD', 'PDF']) {
    const prior = await prisma.exportArtifact.findFirstOrThrow({ where: { reportId: audit.id, exportFormat: format, includeOriginal: false } });
    const regenerated = await post(request(format));
    assert.equal(regenerated.status, 200);
    assert.equal((await regenerated.json()).charged, false);
    const current = await prisma.exportArtifact.findUniqueOrThrow({ where: { id: prior.id } });
    assert.notEqual(current.snapshotHash, prior.snapshotHash, 'newly saved photo invalidates the paid snapshot');
    const bytes = Buffer.from(current.content!, 'base64');
    if (format === 'WORD') {
      const files = unzipSync(bytes);
      assert.match(strFromU8(files['word/document.xml']), /图片来源/);
      assert.ok(Object.keys(files).some(name => name.endsWith('.jpg')));
    } else {
      assert.ok(bytes.includes(photo), 'the article JPEG is embedded');
    }
  }
  assert.deepEqual(await prisma.pointTransaction.findMany({ where: { userId: owner.id }, orderBy: { id: 'asc' } }), ledger);
  await prisma.reportFollowup.create({ data: { id: crypto.randomUUID(), reportId: audit.id, reportVersion: 1, userId: owner.id, question: '追加的第二次追问', answer: '更新后无需再付费' } });
  const newer = await post(request('MARKDOWN'));
  const newerData = await newer.json();
  assert.equal(newer.status, 200);
  assert.equal(newerData.charged, false);
  assert.match(newerData.content, /追加的第二次追问/);
  assert.equal(await prisma.pointTransaction.count({ where: { userId: owner.id } }), 3);
  await prisma.user.update({ where: { id: other.id }, data: { role: 'super_admin' } });
  const adminExport = await post(request('MARKDOWN', 'POST', otherToken));
  assert.equal(adminExport.status, 200);
  const adminMarkdown = (await adminExport.json()).content;
  assert.match(adminMarkdown, /他人的私有回答/);
  assert.doesNotMatch(adminMarkdown, /这项核验材料是什么|追加的第二次追问/);
  assert.equal((await get(request('WORD', 'GET', ''))).status, 401);
  assert.equal((await post(request('WORD', 'POST', token, 'https://foreign.example'))).status, 403);
  console.log('Report export smoke passed: real PDF/Word/Markdown, single first-export charges, zero-balance template refresh, unchanged ledger references, free cache reuse, appendix variants and cleanup, follow-up revisions, account isolation and owner/CSRF enforcement.');
} finally {
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
}
