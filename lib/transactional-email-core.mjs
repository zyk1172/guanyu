// Inline the site's light-theme colors because email clients do not load its CSS.
const colors = {
  background: '#f6f8fb',
  surface: '#ffffff',
  text: '#142d36',
  muted: '#536974',
  border: '#dce5e9',
  primary: '#087b69',
  primarySoft: '#e5f3ef',
};

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]);
}

function lineBreaks(value) {
  return escapeHtml(value).replace(/\r?\n/g, '<br>');
}

/**
 * @param {{
 *   subject: string;
 *   heading?: string;
 *   paragraphs?: string[];
 *   details?: Array<[string, string | number]>;
 *   action?: { label: string; url: string };
 *   note?: string;
 *   code?: string;
 *   lang?: string;
 * }} mail
 */
export function buildTransactionalEmail({
  subject, heading = subject, paragraphs = [], details = [], action, note, code, lang = 'zh-CN',
}) {
  const body = paragraphs.filter(Boolean);
  const text = [
    heading,
    ...body,
    code,
    details.length ? details.map(([label, value]) => `${label}：${value}`).join('\n') : '',
    action ? `${action.label}\n${action.url}` : '',
    note,
  ].filter(Boolean).join('\n\n');

  const detailRows = details.map(([label, value]) => `<tr>
    <th scope="row" width="34%" valign="top" style="padding:8px 12px 8px 0;border-top:1px solid ${colors.border};text-align:left;font-weight:500;color:${colors.muted};overflow-wrap:anywhere">${escapeHtml(label)}</th>
    <td valign="top" style="padding:8px 0;border-top:1px solid ${colors.border};overflow-wrap:anywhere;word-break:break-word">${lineBreaks(value)}</td>
  </tr>`).join('');

  return {
    subject,
    text,
    html: `<div lang="${escapeHtml(lang)}" style="background:${colors.background};color:${colors.text};font:15px/1.7 Arial,'PingFang SC','Microsoft YaHei',sans-serif">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;border-collapse:collapse">
        <tr><td align="center" style="padding:20px 12px">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;max-width:600px;background:${colors.surface};border:1px solid ${colors.border};border-radius:12px;table-layout:fixed">
            <tr><td align="left" style="padding:24px 20px;overflow-wrap:anywhere;word-break:break-word">
              <p style="margin:0 0 16px;color:${colors.primary};font-size:14px;font-weight:700">Guanyu 观隅</p>
              <h1 style="margin:0 0 12px;color:${colors.text};font-size:24px;line-height:1.35;font-weight:700">${escapeHtml(heading)}</h1>
              ${body.map((paragraph) => `<p style="margin:0 0 12px">${lineBreaks(paragraph)}</p>`).join('')}
              ${code ? `<p style="margin:16px 0;padding:12px 8px;border-radius:8px;background:${colors.primarySoft};color:${colors.text};font:700 32px/1.4 Consolas,Monaco,monospace;letter-spacing:.12em;text-align:center">${escapeHtml(code)}</p>` : ''}
              ${detailRows ? `<table width="100%" cellspacing="0" cellpadding="0" style="width:100%;border-collapse:collapse;table-layout:fixed;font-size:14px">${detailRows}</table>` : ''}
              ${action ? `<p style="margin:16px 0 0"><a href="${escapeHtml(action.url)}" style="display:inline-block;padding:11px 16px;background:${colors.primary};color:${colors.surface};border-radius:8px;text-decoration:none;font-size:14px;line-height:22px;font-weight:700">${escapeHtml(action.label)}</a></p>` : ''}
              ${note ? `<p style="margin:16px 0 0;padding-top:12px;border-top:1px solid ${colors.border};color:${colors.muted};font-size:13px;line-height:1.65">${lineBreaks(note)}</p>` : ''}
            </td></tr>
          </table>
        </td></tr>
      </table>
    </div>`,
  };
}

/** @param {{ subject: string; code: string; context?: string }} input */
export function buildVerificationEmail({ subject, code, context }) {
  return buildTransactionalEmail({
    subject,
    heading: subject.replace(/^观隅/, ''),
    code,
    paragraphs: context ? [context] : [],
    note: '验证码 10 分钟内有效。请勿向任何人透露。若非本人操作，请忽略此邮件。',
  });
}

/** @param {{ reportUrl: string; language: string }} input */
export function buildReportReadyEmail({ reportUrl, language }) {
  const chinese = language.startsWith('zh');
  return buildTransactionalEmail(chinese ? {
    subject: '观隅报告已完成',
    heading: '你的报告已完成',
    paragraphs: ['打开报告查看分析结论、证据和待核验的问题。'],
    action: { label: '查看报告', url: reportUrl },
    lang: language,
  } : {
    subject: 'Your Guanyu report is ready',
    heading: 'Your report is ready',
    paragraphs: ['Open the report to review the findings, evidence, and questions that still need verification.'],
    action: { label: 'View report', url: reportUrl },
    lang: 'en',
  });
}
