import { after } from 'next/server';
import crypto from 'crypto';
import nodemailer from 'nodemailer';
import { mergeAdminRecipientEmails } from '@/lib/admin-recipient-core.mjs';
import { buildPendingPaymentDetails } from '@/lib/payment-notification-core.mjs';
import { formatPaymentAmount } from '@/lib/payment-core.mjs';
import { buildReportReadyEmail, buildTransactionalEmail, buildVerificationEmail } from '@/lib/transactional-email-core.mjs';
import type { Prisma } from '@/lib/generated/prisma/client';
import { decryptSecret, encryptSecret } from '@/lib/secret';
import { directMailReceipt, getEmailProviderPlan, normalizeEmailError, smtpDeliveryFailure } from '@/lib/email-delivery-core.mjs';
import { ensureRuntimeSchema } from '@/lib/db-bootstrap';
import { prisma } from '@/lib/prisma';

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

export interface TrackedEmailInput extends SendEmailInput {
  category: 'access_code' | 'security_notice' | 'report_completed' | 'account_banned' | 'account_unbanned' | 'credits_granted' | 'order_confirmed' | 'order_rejected' | 'welcome' | 'register_code' | 'login_code' | 'password_reset' | 'password_changed' | 'admin_message' | 'order_submitted' | 'feedback_submitted';
  userId?: string | null;
  auditId?: string | null;
  metadata?: Record<string, unknown>;
}

function percentEncode(value: string) {
  return encodeURIComponent(value)
    .replace(/\+/g, '%20')
    .replace(/\*/g, '%2A')
    .replace(/%7E/g, '~');
}

function aliyunConfigured() {
  return Boolean(
    process.env.ALIYUN_ACCESS_KEY_ID &&
    process.env.ALIYUN_ACCESS_KEY_SECRET &&
    process.env.ALIYUN_DM_ACCOUNT_NAME
  );
}

function smtpConfigured() {
  return Boolean(
    process.env.SMTP_HOST &&
    process.env.SMTP_USER &&
    process.env.SMTP_PASS
  );
}

type MailReceipt = { requestId?: string; messageId?: string };

class MailTransportError extends Error {
  constructor(message: string, readonly status: 'failed' | 'temporary_failure' | 'unknown', readonly receipt?: MailReceipt) {
    super(message);
  }
}

function signAliyunParams(params: Record<string, string>, secret: string) {
  const canonical = Object.keys(params)
    .sort()
    .map((key) => `${percentEncode(key)}=${percentEncode(params[key])}`)
    .join('&');
  const stringToSign = `POST&%2F&${percentEncode(canonical)}`;
  return crypto
    .createHmac('sha1', `${secret}&`)
    .update(stringToSign)
    .digest('base64');
}

async function sendWithAliyunDirectMail(input: SendEmailInput) {
  const accessKeyId = process.env.ALIYUN_ACCESS_KEY_ID || '';
  const accessKeySecret = process.env.ALIYUN_ACCESS_KEY_SECRET || '';
  const accountName = process.env.ALIYUN_DM_ACCOUNT_NAME || '';
  const fromAlias = process.env.ALIYUN_DM_FROM_ALIAS || '观隅';
  const regionId = process.env.ALIYUN_DM_REGION || 'cn-hangzhou';

  const params: Record<string, string> = {
    AccessKeyId: accessKeyId,
    AccountName: accountName,
    Action: 'SingleSendMail',
    AddressType: '1',
    Format: 'JSON',
    FromAlias: fromAlias,
    HtmlBody: input.html,
    ...(input.text?.trim() ? { TextBody: input.text } : {}),
    RegionId: regionId,
    ReplyToAddress: 'false',
    SignatureMethod: 'HMAC-SHA1',
    SignatureNonce: crypto.randomUUID(),
    SignatureVersion: '1.0',
    Subject: input.subject,
    Timestamp: new Date().toISOString(),
    ToAddress: input.to,
    Version: '2015-11-23',
  };
  params.Signature = signAliyunParams(params, accessKeySecret);

  if (!/^[a-z0-9-]{1,40}$/.test(regionId)) throw new MailTransportError('DirectMail 地域无效。', 'failed');
  const endpoint = regionId === 'cn-hangzhou' ? 'dm.aliyuncs.com' : `dm.${regionId}.aliyuncs.com`;
  const body = new URLSearchParams(params);
  const response = await fetch(`https://${endpoint}/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(8_000),
    redirect: 'error',
  });

  const { requestId, messageId, code } = directMailReceipt(await response.json().catch(() => null));
  const receipt = { requestId, messageId };
  if (!response.ok || code) {
    const status = response.status === 429 || code === 'Throttling' ? 'temporary_failure'
      : response.status >= 500 ? 'unknown' : 'failed';
    throw new MailTransportError(`DirectMail HTTP ${response.status}${code ? ` ${code}` : ''}`, status, receipt);
  }
  if (!requestId) throw new MailTransportError('DirectMail 未返回有效的接受凭证。', 'unknown', receipt);
  return receipt;
}

async function sendWithSmtp(input: SendEmailInput) {
  const port = Number.parseInt(process.env.SMTP_PORT || '465', 10);
  const secure = process.env.SMTP_SECURE === 'false' ? false : port === 465;
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure,
    requireTLS: !secure,
    connectionTimeout: 5_000,
    greetingTimeout: 5_000,
    socketTimeout: 8_000,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });

  const fromAddress = process.env.SMTP_FROM || process.env.SMTP_USER || '';
  const fromName = process.env.SMTP_FROM_NAME || '观隅';
  const result = await transporter.sendMail({
    from: { name: fromName, address: fromAddress },
    replyTo: process.env.SMTP_REPLY_TO?.trim() || undefined,
    to: input.to,
    subject: input.subject,
    text: input.text,
    html: input.html,
  });
  if (!result.accepted.length) throw new MailTransportError('SMTP 未接受收件地址。', 'failed');
  return { messageId: result.messageId };
}

function configuredProvider() {
  const plan = getEmailProviderPlan({ smtpConfigured: smtpConfigured(), aliyunConfigured: aliyunConfigured() });
  const selected = process.env.GUANYU_EMAIL_PROVIDER?.trim();
  return selected ? plan.find(provider => provider === selected) : plan[0];
}

async function createDelivery(input: TrackedEmailInput, tx: Prisma.TransactionClient, payloadEncrypted?: string) {
  return tx.emailDelivery.create({ data: {
    userId: input.userId || null,
    auditId: input.auditId || null,
    category: input.category,
    recipient: input.to,
    subject: input.subject,
    status: 'pending',
    payloadEncrypted,
    metadataJson: JSON.stringify(input.metadata || {}),
  } });
}

async function deliverEmail(deliveryId: string, input: SendEmailInput, attempts: number, category: string) {
  const provider = configuredProvider();
  let status: 'accepted' | 'failed' | 'temporary_failure' | 'unknown' = 'failed';
  let error: string | null = null;
  let receipt: MailReceipt = {};
  if (!provider) {
    if (process.env.NODE_ENV !== 'production') console.log('[dev-email]', JSON.stringify(input, null, 2));
    error = '邮件通道未配置。';
  } else {
    try {
      receipt = provider === 'smtp' ? await sendWithSmtp(input) : await sendWithAliyunDirectMail(input);
      status = 'accepted';
    } catch (failure) {
      if (failure instanceof MailTransportError) {
        status = failure.status;
        error = normalizeEmailError(failure);
        receipt = failure.receipt || {};
      } else if (provider === 'smtp') {
        const smtp = smtpDeliveryFailure(failure);
        status = smtp.status as typeof status;
        error = smtp.detail;
      } else {
        status = 'unknown';
        error = 'DirectMail 上游接受状态不明。';
      }
    }
  }

  try {
    await prisma.emailDelivery.update({
      where: { id: deliveryId },
      data: {
        status, error, provider: provider ?? null,
        providerRequestId: receipt.requestId ?? null,
        providerMessageId: receipt.messageId ?? null,
        sentAt: status === 'accepted' ? new Date() : null,
        ...(status !== 'temporary_failure' || attempts >= 3 ? { payloadEncrypted: null } : {}),
      },
    });
  } catch {
    console.error('[email-delivery] tracking update failed', { deliveryId, provider, status });
  }
  if (provider || process.env.NODE_ENV === 'production') {
    const details = { deliveryId, category, provider: provider || 'none', status, error, providerRequestId: receipt.requestId,
      recipientProvider: /@(?:gmail|googlemail)\.com$/i.test(input.to) ? 'gmail' : 'other' };
    if (status === 'accepted') console.info('[email-delivery]', details);
    else console.warn('[email-delivery]', details);
  }
  return { accepted: status === 'accepted', provider: provider || 'none', deliveryId, status, error };
}

export async function sendTrackedEmail(input: TrackedEmailInput) {
  await ensureRuntimeSchema();
  const delivery = await createDelivery(input, prisma);
  await prisma.emailDelivery.update({
    where: { id: delivery.id },
    data: { status: 'sending', attempts: 1 },
  });
  return deliverEmail(delivery.id, input, 1, input.category);
}

export function queueTrackedEmail(input: TrackedEmailInput, tx: Prisma.TransactionClient) {
  return createDelivery(input, tx, encryptSecret(JSON.stringify({ html: input.html, text: input.text })));
}

export function scheduleEmailDelivery() {
  try {
    after(async () => {
      await dispatchQueuedEmails().catch(() => console.error('[email-delivery] queue dispatch failed'));
    });
  } catch {
    // Standalone callers can persist outbox entries without a Next.js request.
  }
}

const REPORT_EMAIL_CATEGORIES = ['report_completed', 'audit_created'];
const SKIPPED_REPORT_EMAIL = {
  status: 'skipped',
  error: '用户已关闭报告邮件通知。',
  payloadEncrypted: null,
};

export async function setReportEmailPreference(userId: string, enabled: boolean) {
  await ensureRuntimeSchema();
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.update({
      where: { id: userId },
      data: { reportEmailEnabled: enabled },
      select: { reportEmailEnabled: true },
    });
    if (!user.reportEmailEnabled) {
      await tx.emailDelivery.updateMany({
        where: {
          userId,
          category: { in: REPORT_EMAIL_CATEGORIES },
          status: { in: ['pending', 'temporary_failure'] },
        },
        data: SKIPPED_REPORT_EMAIL,
      });
    }
    return user.reportEmailEnabled;
  });
}

export async function dispatchQueuedEmails(limit = 10) {
  const now = Date.now();
  await prisma.emailDelivery.updateMany({
    where: { status: 'sending', updatedAt: { lte: new Date(now - 5 * 60_000) } },
    data: { status: 'unknown', error: '发送中断，服务商接受状态未知。', payloadEncrypted: null },
  });

  const queued = await prisma.emailDelivery.findMany({
    where: {
      payloadEncrypted: { not: null },
      attempts: { lt: 3 },
      OR: [{ status: 'pending' }, { status: 'temporary_failure', updatedAt: { lte: new Date(now - 60_000) } }],
    },
    orderBy: { updatedAt: 'asc' },
    take: limit,
  });

  await Promise.all(queued.map(async (row) => {
    const claim = await prisma.emailDelivery.updateMany({
      where: { id: row.id, status: row.status, attempts: row.attempts },
      data: { status: 'sending', attempts: { increment: 1 } },
    });
    if (!claim.count) return;
    // The owner may have disabled report mail while this delivery was being claimed.
    if (row.userId && REPORT_EMAIL_CATEGORIES.includes(row.category)) {
      const user = await prisma.user.findUnique({
        where: { id: row.userId },
        select: { reportEmailEnabled: true },
      });
      if (!user?.reportEmailEnabled) {
        await prisma.emailDelivery.update({
          where: { id: row.id },
          data: SKIPPED_REPORT_EMAIL,
        });
        return;
      }
    }
    const payload = decryptSecret(row.payloadEncrypted);
    if (!payload) {
      await prisma.emailDelivery.update({
        where: { id: row.id },
        data: { status: 'failed', error: '待发邮件无法解密。', payloadEncrypted: null },
      });
      return;
    }
    const body = JSON.parse(payload) as Pick<SendEmailInput, 'html' | 'text'>;
    await deliverEmail(row.id, { ...body, to: row.recipient, subject: row.subject }, row.attempts + 1, row.category);
  }));
  return queued.length;
}

export async function sendRegisterCodeEmail(email: string, code: string) {
  return sendTrackedEmail({
    category: 'register_code',
    to: email,
    ...buildVerificationEmail({ subject: '观隅注册验证码', code }),
  });
}

export async function sendLoginCodeEmail(email: string, code: string) {
  return sendTrackedEmail({
    category: 'login_code',
    to: email,
    ...buildVerificationEmail({ subject: '观隅登录验证码', code }),
  });
}

export async function sendPasswordResetCodeEmail(email: string, code: string) {
  return sendTrackedEmail({
    category: 'password_reset',
    to: email,
    ...buildVerificationEmail({
      subject: '观隅密码重置验证码',
      code,
      context: '请在重置密码页面输入此验证码。',
    }),
  });
}

export async function queuePasswordChanged(tx: Prisma.TransactionClient, input: { userId: string; email: string }) {
  return queueTrackedEmail({
    category: 'password_changed',
    userId: input.userId,
    to: input.email,
    ...buildTransactionalEmail({
      subject: '观隅账号密码已修改',
      heading: '账号密码已修改',
      paragraphs: ['你的观隅账号密码刚刚被修改。若非本人操作，请立即重置密码并联系管理员。'],
      action: { label: '前往登录', url: appUrl('/login') },
    }),
  }, tx);
}

function appUrl(path = '/') {
  const base = process.env.NEXTAUTH_URL || process.env.APP_URL || 'https://guanyu-seven.vercel.app';
  return `${base.replace(/\/$/, '')}${path}`;
}

async function adminNotifyRecipients() {
  const configuredValues = [
    process.env.ADMIN_NOTIFY_EMAILS,
    process.env.SUPER_ADMIN_EMAILS,
    process.env.ALIYUN_DM_REPLY_TO,
  ];
  const configuredSuperAdminEmails = String(process.env.SUPER_ADMIN_EMAILS || '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
  const administrators = await prisma.user.findMany({
    where: {
      OR: [
        { role: 'super_admin' },
        ...(configuredSuperAdminEmails.length ? [{ email: { in: configuredSuperAdminEmails } }] : []),
      ],
    },
    select: { email: true },
  });
  return mergeAdminRecipientEmails(configuredValues, administrators.map((user) => user.email));
}

function formatPointBalance(creditBalance?: number | null, creditBalanceCents?: number | null) {
  const cents = creditBalanceCents && creditBalanceCents > 0
    ? creditBalanceCents
    : Number(creditBalance || 0) * 100;
  return Number((cents / 100).toFixed(1));
}

export async function queueWelcomeEmail(tx: Prisma.TransactionClient, email: string) {
  return queueTrackedEmail({
    category: 'welcome',
    to: email,
    ...buildTransactionalEmail({
      subject: '欢迎使用观隅',
      paragraphs: [
        '在首页粘贴新闻链接或正文，即可开始分析。',
        '在「我的审视」中查看报告、继续追问或导出。观隅帮助你区分原文陈述、推断和待核验的问题。',
      ],
      action: { label: '打开观隅', url: appUrl('/') },
      note: '报告仅供辅助阅读和进一步核验，不构成事实认定、法律意见、投资或医疗建议、行政决定或其他专业意见。',
    }),
  }, tx);
}

export async function notifyAdminsPendingOrder(input: {
  orderId: string;
  userEmail?: string | null;
  userId: string;
  packageName: string;
  amountCents: number;
  currency: string;
  points: number;
  paymentMethod: string;
  paymentNote?: string | null;
  userName?: string | null;
  planType?: string | null;
  creditBalance?: number | null;
  creditBalanceCents?: number | null;
  orderCreatedAt: Date | string;
}) {
  const recipients = await adminNotifyRecipients();
  if (recipients.length === 0) return { accepted: false, provider: 'no-recipient' };

  const amount = formatPaymentAmount(input.amountCents, input.currency);
  const accountLabel = input.userName ? `${input.userName} <${input.userEmail || input.userId}>` : (input.userEmail || input.userId);
  const orderCreatedAt = new Date(input.orderCreatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
  const mail = buildTransactionalEmail({
    subject: `观隅待确认订单：${input.packageName} / ${amount}`,
    heading: '有一笔新订单待确认',
    details: [
      ['用户', accountLabel],
      ['账号 ID', input.userId],
      ['当前套餐', input.planType || 'free'],
      ['当前点数', formatPointBalance(input.creditBalance, input.creditBalanceCents)],
      ...buildPendingPaymentDetails(input),
      ['下单时间', orderCreatedAt],
    ],
    action: { label: '进入账号管理', url: appUrl('/account') },
  });
  const results = await Promise.all(recipients.map((recipient) => sendTrackedEmail({
    category: 'order_submitted',
    to: recipient,
    ...mail,
  })));
  return { accepted: results.some((result) => result.accepted), provider: results.find((result) => result.accepted)?.provider || 'none' };
}

export async function notifyUserPendingOrder(input: {
  userEmail?: string | null;
  orderId: string;
  packageName: string;
  amountCents: number;
  currency: string;
  points: number;
  paymentMethod: string;
  paymentNote?: string | null;
}) {
  if (!input.userEmail) return { accepted: false, provider: 'no-recipient' };

  return sendTrackedEmail({
    category: 'order_submitted',
    to: input.userEmail,
    ...buildTransactionalEmail({
      subject: `观隅订单已提交，等待确认：${input.packageName}`,
      heading: '订单已提交',
      paragraphs: ['付款订单正在等待管理员确认，确认后权益会自动写入你的账号。'],
      details: buildPendingPaymentDetails(input),
      note: '若付款信息有误，请联系管理员并提供订单 ID。',
    }),
  });
}

export async function queueReportCompleted(tx: Prisma.TransactionClient, auditId: string) {
  const audit = await tx.audit.findUnique({
    where: { id: auditId },
    select: {
      id: true, userId: true, reportLanguage: true,
      user: { select: { email: true, emailVerified: true, reportEmailEnabled: true } },
    },
  });
  if (!audit?.user.emailVerified || !audit.user.reportEmailEnabled) return;
  const reportUrl = appUrl(`/audits/${encodeURIComponent(audit.id)}`);
  await queueTrackedEmail({
    ...buildReportReadyEmail({ reportUrl, language: audit.reportLanguage || '' }),
    to: audit.user.email,
    category: 'report_completed',
    userId: audit.userId,
    auditId: audit.id,
  }, tx);
}

export async function notifyAccountAccessChanged(input: {
  userId: string;
  email: string;
  isBanned: boolean;
  reason?: string;
}) {
  const subject = input.isBanned ? '观隅账号已暂停使用' : '观隅账号已恢复使用';
  const headline = input.isBanned ? '你的观隅账号已被暂停' : '你的观隅账号已恢复';
  const message = input.isBanned
    ? '账号目前无法登录、创建报告或提交订单。如认为该处理有误，请联系管理员并提供注册邮箱。'
    : '你现在可以重新登录、创建报告和使用账号内的有效点数。';
  return sendTrackedEmail({
    category: input.isBanned ? 'account_banned' : 'account_unbanned',
    userId: input.userId,
    to: input.email,
    ...buildTransactionalEmail({
      subject,
      heading: headline,
      paragraphs: [message],
      details: input.reason ? [['说明', input.reason]] : [],
      action: { label: '打开观隅', url: appUrl('/login') },
    }),
  });
}

export async function notifyCreditsGranted(input: {
  userId: string;
  email: string;
  points: number;
  balance: number;
  reason: string;
}) {
  return sendTrackedEmail({
    category: 'credits_granted',
    userId: input.userId,
    to: input.email,
    ...buildTransactionalEmail({
      subject: '观隅点数已到账',
      details: [['本次增加', `${input.points} 点`], ['当前可用', `${input.balance} 点`], ['原因', input.reason]],
      action: { label: '查看账号点数', url: appUrl('/account') },
    }),
  });
}

export async function notifyOrderDecision(input: {
  userId: string;
  email: string;
  packageName: string;
  confirmed: boolean;
  adminNote?: string | null;
}) {
  const subject = input.confirmed ? '观隅订单已确认' : '观隅订单未获确认';
  const message = input.confirmed
    ? `你的“${input.packageName}”订单已确认，权益已写入账号。`
    : `你的“${input.packageName}”订单未获确认。请核对付款备注和转账信息后重新提交。`;
  return sendTrackedEmail({
    category: input.confirmed ? 'order_confirmed' : 'order_rejected',
    userId: input.userId,
    to: input.email,
    ...buildTransactionalEmail({
      subject,
      paragraphs: [message],
      details: input.adminNote ? [['管理员说明', input.adminNote]] : [],
      action: { label: '查看账号', url: appUrl('/account') },
    }),
  });
}

export async function notifyAdminsFeedback(input: {
  userId: string;
  userEmail?: string | null;
  userName?: string | null;
  category: string;
  message: string;
  submittedAt?: Date | string;
}) {
  const recipients = await adminNotifyRecipients();
  if (recipients.length === 0) return { accepted: false, provider: 'no-recipient', recipientCount: 0 };

  const submittedAt = new Date(input.submittedAt || new Date()).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
  const accountLabel = input.userName
    ? `${input.userName} <${input.userEmail || input.userId}>`
    : (input.userEmail || input.userId);
  const mail = buildTransactionalEmail({
    subject: `观隅用户反馈：${input.category}`,
    heading: '收到新的用户反馈',
    paragraphs: [input.message],
    details: [
      ['反馈类型', input.category],
      ['反馈用户', accountLabel],
      ['账号 ID', input.userId],
      ['提交时间', submittedAt],
    ],
    action: { label: '进入账号管理', url: appUrl('/account') },
  });

  const results = await Promise.all(recipients.map((recipient) => sendTrackedEmail({
    category: 'feedback_submitted',
    to: recipient,
    userId: input.userId,
    ...mail,
    metadata: {
      recipientRole: 'administrator',
      feedbackCategory: input.category,
      creatorEmail: input.userEmail || null,
    },
  })));

  return {
    accepted: results.some((result) => result.accepted),
    provider: results.find((result) => result.accepted)?.provider || 'none',
    recipientCount: recipients.length,
  };
}
