import { expireUnpaidOrders } from './expire-orders';
import { HOME_NEWS_RETENTION_MS } from './home-news-types';
import { recoverExpiredServiceOperations } from '@/lib/service-operation';
import { prisma } from '@/lib/prisma';
import { hashForStorage } from '@/lib/rate-limit';

export async function exportUserData(userId: string) {
  const [
    user,
    settings,
    audits,
    purchaseOrders,
    pointTransactions,
    discussionMessages,
    emailDeliveries,
    exportArtifacts,
    reportFollowups,
    rssFeeds,
    extensionSessions,
    savedArticles,
    serviceOperations,
    modelUsageEvents,
    auditJobs,
    discussionReports,
    extensionLinkCodes,
    passkeys,
  ] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId } }),
    prisma.userSettings.findUnique({ where: { userId } }),
    prisma.audit.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } }),
    prisma.purchaseOrder.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } }),
    prisma.pointTransaction.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } }),
    prisma.reportDiscussionMessage.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } }),
    prisma.emailDelivery.findMany({ where: { userId }, omit: { payloadEncrypted: true }, orderBy: { createdAt: 'desc' } }),
    prisma.exportArtifact.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } }),
    prisma.reportFollowup.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } }),
    prisma.rssFeed.findMany({ where: { ownerUserId: userId }, orderBy: { createdAt: 'desc' } }),
    prisma.extensionSession.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } }),
    prisma.savedArticle.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } }),
    prisma.serviceOperation.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } }),
    prisma.modelUsageEvent.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } }),
    prisma.auditJob.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } }),
    prisma.discussionReport.findMany({ where: { reporterUserId: userId }, orderBy: { createdAt: 'desc' } }),
    prisma.extensionLinkCode.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } }),
    prisma.passkey.findMany({ where: { userId }, select: { name: true, createdAt: true, lastUsedAt: true } }),
  ]);

  if (!user) throw new Error('账号不存在。');

  return {
    exportedAt: new Date().toISOString(),
    passkeys,
    user: {
      id: user.id,
      email: user.email,
      reportEmailEnabled: user.reportEmailEnabled,
      name: user.name,
      image: user.image,
      gender: user.gender,
      country: user.country,
      role: user.role,
      isBanned: user.isBanned,
      planType: user.planType,
      creditBalanceAmount: String(user.creditBalanceAmount),
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    },
    settings: settings ? {
      defaultReasoningDepth: settings.defaultReasoningDepth,
      defaultReportLanguage: settings.defaultReportLanguage,
      defaultIsPublic: settings.defaultIsPublic,
      defaultEnableCharts: settings.defaultEnableCharts,
      modelSource: settings.modelSource,
      defaultPlatformModelConfigId: settings.defaultPlatformModelConfigId,
      hasLlmApiKey: Boolean(settings.llmApiKeyEncrypted),
      hasTavilyApiKey: Boolean(settings.tavilyApiKeyEncrypted),
      hasSerperApiKey: Boolean(settings.serperApiKeyEncrypted),
      searchProvider: settings.searchProvider,
      hasDeepseekApiKey: Boolean(settings.deepseekApiKeyEncrypted),
      rssFeedUrlsJson: settings.rssFeedUrlsJson,
      createdAt: settings.createdAt,
      updatedAt: settings.updatedAt,
    } : null,
    audits,
    purchaseOrders,
    pointTransactions,
    discussionMessages,
    emailDeliveries,
    exportArtifacts,
    reportFollowups,
    rssFeeds,
    extensionSessions: extensionSessions.map((session) => ({
      id: session.id,
      name: session.name,
      browser: session.browser,
      lastUsedAt: session.lastUsedAt,
      expiresAt: session.expiresAt,
      revokedAt: session.revokedAt,
      createdAt: session.createdAt,
    })),
    savedArticles,
    serviceOperations: serviceOperations.map((operation) => ({
      id: operation.id,
      operation: operation.operation,
      status: operation.status,
      currentAttempt: operation.currentAttempt,
      reservedCredits: operation.reservedCredits,
      resultHash: operation.resultHash,
      errorCode: operation.errorCode,
      createdAt: operation.createdAt,
      updatedAt: operation.updatedAt,
    })),
    modelUsageEvents,
    auditJobs: auditJobs.map((job) => ({
      id: job.id,
      status: job.status,
      auditId: job.auditId,
      error: job.error,
      attemptCount: job.attemptCount,
      creditCostCents: job.creditCostCents,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    })),
    discussionReports,
    extensionLinkCodes: extensionLinkCodes.map((code) => ({
      id: code.id,
      usedAt: code.usedAt,
      expiresAt: code.expiresAt,
      createdAt: code.createdAt,
    })),
  };
}

export async function deleteUserAccount(userId: string, email: string) {
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { sessionVersion: { increment: 1 } },
    });
    await tx.extensionSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await tx.verificationCode.deleteMany({
      where: { email: String(email || '').trim().toLowerCase() },
    });
    await tx.emailDelivery.updateMany({
      where: { userId },
      data: {
        recipient: '[deleted]',
        subject: '[deleted]',
        error: null,
        metadataJson: '{}',
      },
    });
    await tx.accountDeletionLog.create({
      data: {
        userIdHash: hashForStorage(userId),
        emailHash: hashForStorage(String(email || '').trim().toLowerCase()),
      },
    });
    await tx.user.delete({ where: { id: userId } });
  });
}

export async function anonymizeExpiredEmailDeliveries(retentionDays = 90) {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  return prisma.emailDelivery.updateMany({
    where: { createdAt: { lt: cutoff } },
    data: {
      recipient: '[deleted]',
      subject: '[deleted]',
      error: null,
      metadataJson: '{}',
    },
  });
}

export async function cleanupExpiredAuditJobInputs() {
  const now = new Date();
  const failed = await prisma.auditJob.updateMany({
    where: {
      status: 'failed',
      inputRetentionExpiresAt: { lt: now },
    },
    data: {
      inputJson: '{}',
      error: '原始输入已按保留期清理。',
    },
  });
  const staleRunning = await prisma.auditJob.updateMany({
    where: {
      status: { in: ['pending', 'running'] },
      createdAt: { lt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
    },
    data: {
      status: 'failed',
      inputJson: '{}',
      error: '任务超时，原始输入已按保留期清理。',
      leaseExpiresAt: null,
      lastHeartbeatAt: null,
      nextAttemptAt: null,
      workerId: null,
    },
  });
  const maxAttempts = Math.max(1, Number(process.env.PLATFORM_ANALYSIS_MAX_RETRIES || 1) + 1);
  const expiredLeaseJobs = await prisma.auditJob.findMany({
    where: { status: 'running', leaseExpiresAt: { lte: now } },
    select: { id: true, attemptCount: true },
  });
  let recoveredExpiredLeases = 0;
  for (const job of expiredLeaseJobs) {
    const terminal = job.attemptCount >= maxAttempts;
    const updated = await prisma.auditJob.updateMany({
      where: { id: job.id, status: 'running', leaseExpiresAt: { lte: now } },
      data: terminal
        ? {
            status: 'failed',
            error: '审视任务执行超时，重试次数已用完。',
            leaseExpiresAt: null,
            lastHeartbeatAt: null,
            nextAttemptAt: null,
            workerId: null,
            inputRetentionExpiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          }
        : {
            status: 'pending',
            leaseExpiresAt: null,
            lastHeartbeatAt: null,
            workerId: null,
            nextAttemptAt: now,
          },
    });
    recoveredExpiredLeases += updated.count;
  }
  return { failed, staleRunning, recoveredExpiredLeases };
}

export async function runPrivacyCleanup() {
  const expiredUnpaidOrders = (await expireUnpaidOrders()).count;
  await prisma.newsHeadlineHistory.deleteMany({ where: { postedAt: { lt: new Date(Date.now() - HOME_NEWS_RETENTION_MS) } } });
  const newsSearchCaches = await prisma.newsSearchCache.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  const traffic = await prisma.pageView.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 90 * 86400_000) } } });
  const passkeyChallenges = await prisma.passkeyChallenge.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  const retentionDays = Number(process.env.EMAIL_DELIVERY_RETENTION_DAYS || 90);
  const emails = await anonymizeExpiredEmailDeliveries(retentionDays);
  const jobs = await cleanupExpiredAuditJobInputs();
  const now = new Date();
  await prisma.auditPublicView.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - 7 * 86400_000) } } });
  const verificationCodes = await prisma.verificationCode.deleteMany({
    where: {
      OR: [
        { consumedAt: { not: null } },
        { expiresAt: { lt: now } },
        { createdAt: { lt: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000) } },
      ],
    },
  });
  const extensionLinkCodes = await prisma.extensionLinkCode.deleteMany({
    where: {
      OR: [
        { usedAt: { not: null } },
        { expiresAt: { lt: now } },
      ],
    },
  });
  await prisma.auditManagementRequest.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000) } },
  });
  const expiredServiceOperations = await recoverExpiredServiceOperations();
  const serviceOperations = await prisma.serviceOperation.updateMany({
    where: {
      status: 'COMPLETED',
      createdAt: { lt: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000) },
      resultJson: { not: null },
    },
    data: { resultJson: null },
  });
  return { expiredUnpaidOrders, emails, jobs, verificationCodes, extensionLinkCodes, serviceOperations, expiredServiceOperations, traffic, passkeyChallenges, newsSearchCaches };
}
