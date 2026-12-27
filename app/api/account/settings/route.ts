import { normalizeReportTone } from '@/lib/report-tone';
import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { getSuperAdminStatus } from '@/lib/admin';
import { prisma } from '@/lib/prisma';
import { encryptSecret } from '@/lib/secret';
import { assertPersonalModelEndpoint, normalizeModelBaseUrl, personalModelProvider, personalModelProviders, sameModelBaseUrl } from '@/lib/model-endpoint';
import { Prisma } from '@/lib/generated/prisma/client';
import { getOrCreateAppSetting, hasActivePro } from '@/lib/billing';
import { ensureRuntimeSchema } from '@/lib/db-bootstrap';
import { DEFAULT_RSS_FEED_IDS, getEffectiveRssSourceConfig, getRssSourceCatalog, normalizeRssSourceConfig } from '@/lib/rss-core.mjs';
import { assertPublicOutboundUrl } from '@/lib/safe-outbound';
import { cacheDel, CACHE_KEYS } from '@/lib/cache';
import { sameOriginResponse } from '@/lib/request-security';
import { ensurePlatformModelBaseline } from '@/lib/platform-models';
import { deepseekSettingsUpdate } from '@/lib/deepseek-settings';
import { paidSearchAllowed, customWebResearchEnabled } from '@/lib/web-search-policy';

const VALID_THINKING_DEPTHS = new Set(['none', 'low', 'medium', 'high', 'extreme', 'quick', 'standard', 'deep', 'exhaustive']);
const VALID_TAVILY_DEPTHS = new Set(['basic', 'advanced']);
const VALID_REPORT_LANGUAGES = new Set(['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'de-DE', 'it-IT']);

function normalizeThinkingDepth(depth: unknown) {
  if (typeof depth !== 'string') return 'medium';
  if (!VALID_THINKING_DEPTHS.has(depth)) return 'medium';
  const legacyMap: Record<string, string> = {
    quick: 'low',
    standard: 'medium',
    deep: 'high',
    exhaustive: 'extreme',
  };
  return legacyMap[depth] || depth;
}

function withSafeModelFields<T extends { llmApiKeyEncrypted?: string | null; tavilyApiKeyEncrypted?: string | null; serperApiKeyEncrypted?: string | null; deepseekApiKeyEncrypted?: string | null }>(settings: T) {
  const { llmApiKeyEncrypted, tavilyApiKeyEncrypted, serperApiKeyEncrypted, deepseekApiKeyEncrypted, ...safeSettings } = settings;
  return {
    ...safeSettings,
    paidSearchAllowed: paidSearchAllowed(),
    customWebResearchEnabled: customWebResearchEnabled(),
    hasLlmApiKey: Boolean(llmApiKeyEncrypted),
    hasTavilyApiKey: Boolean(tavilyApiKeyEncrypted),
    hasSerperApiKey: Boolean(serperApiKeyEncrypted),
    hasDeepseekApiKey: Boolean(deepseekApiKeyEncrypted),
  };
}

export async function GET(request: Request) {
  try {
    await ensureRuntimeSchema();
    const user = await getCurrentUser(request);
    if (!user) {
      return NextResponse.json({ error: '请登录后再操作。' }, { status: 401 });
    }

    const userId = user.id;
    const [settings, account, isSuperAdmin, appSetting] = await Promise.all([
      prisma.userSettings.findUnique({
        where: { userId },
      }),
      prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          role: true,
          planType: true,
          proAccessExpiresAt: true,
          createdAt: true,
        },
      }),
      getSuperAdminStatus(userId),
      getOrCreateAppSetting(),
    ]);

    if (!account) {
      return NextResponse.json({ error: '账号不存在，请重新登录。' }, { status: 401 });
    }

    const canUseOwnApi = isSuperAdmin || hasActivePro(account);
    const rssSourceCatalog = getRssSourceCatalog().map(source => ({
      ...source,
      recommended: DEFAULT_RSS_FEED_IDS.includes(source.id),
    }));

    if (!settings) {
      // 预防性创建：如果用户不小心丢了配置
      const newSettings = await prisma.userSettings.create({
        data: {
          userId,
            defaultModelName: process.env.OPENAI_MODEL_DEFAULT || 'gpt-4o',
            llmBaseUrl: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
            defaultReasoningDepth: 'medium',
            defaultReportLanguage: 'zh-CN',
            defaultIsPublic: false,
          defaultEnableCharts: true,
        },
      });
      const safeSettings = withSafeModelFields(newSettings);
      const rssFeedConfig = getEffectiveRssSourceConfig({
        canUseOwnApi,
        adminConfig: appSetting.adminRssFeedIdsJson,
        personalConfig: newSettings.rssFeedUrlsJson,
      });
      return NextResponse.json({
        ...safeSettings,
        ...(!canUseOwnApi ? {
          defaultModelName: appSetting.adminModelName,
          llmBaseUrl: appSetting.adminLlmBaseUrl,
          enableTavilySearch: appSetting.enableAdminTavilySearch,
          enableSerperSearch: appSetting.enableAdminSerperSearch,
          hasLlmApiKey: Boolean(appSetting.adminLlmApiKeyEncrypted),
          hasTavilyApiKey: Boolean(appSetting.adminTavilyApiKeyEncrypted),
          hasSerperApiKey: Boolean(appSetting.adminSerperApiKeyEncrypted),
        } : {}),
        account,
        isSuperAdmin,
        canUseOwnApi,
        modelConfigSource: canUseOwnApi ? 'personal' : 'admin',
        rssFeedConfig,
        rssConfigSource: canUseOwnApi ? 'personal' : 'admin',
        rssSourceCatalog,
      });
    }

    const safeSettings = withSafeModelFields(settings);
    const rssFeedConfig = getEffectiveRssSourceConfig({
      canUseOwnApi,
      adminConfig: appSetting.adminRssFeedIdsJson,
      personalConfig: settings.rssFeedUrlsJson,
    });
    return NextResponse.json({
      ...safeSettings,
      ...(!canUseOwnApi ? {
        defaultModelName: appSetting.adminModelName,
        llmBaseUrl: appSetting.adminLlmBaseUrl,
        enableTavilySearch: appSetting.enableAdminTavilySearch,
        enableSerperSearch: appSetting.enableAdminSerperSearch,
        hasLlmApiKey: Boolean(appSetting.adminLlmApiKeyEncrypted),
        hasTavilyApiKey: Boolean(appSetting.adminTavilyApiKeyEncrypted),
        hasSerperApiKey: Boolean(appSetting.adminSerperApiKeyEncrypted),
      } : {}),
      account,
      isSuperAdmin,
      canUseOwnApi,
      modelConfigSource: canUseOwnApi ? 'personal' : 'admin',
      rssFeedConfig,
      rssConfigSource: canUseOwnApi ? 'personal' : 'admin',
      rssSourceCatalog,
    });
  } catch (error: any) {
    console.error('GET settings error:', error);
    return NextResponse.json({ error: '获取设置失败' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const originError = sameOriginResponse(request);
    if (originError) return originError;
    await ensureRuntimeSchema();
    await ensurePlatformModelBaseline();
    const user = await getCurrentUser(request);
    if (!user) {
      return NextResponse.json({ error: '请登录后再操作。' }, { status: 401 });
    }

    const userId = user.id;
    const body = await request.json();
    const [account, isSuperAdmin, currentSettings] = await Promise.all([
      prisma.user.findUnique({
        where: { id: userId },
        select: { planType: true, proAccessExpiresAt: true },
      }),
      getSuperAdminStatus(userId),
      prisma.userSettings.findUnique({
        where: { userId },
        select: { llmProvider: true, llmBaseUrl: true, llmApiKeyEncrypted: true, searchProvider: true, deepseekApiKeyEncrypted: true },
      }),
    ]);
    const canUseOwnApi = isSuperAdmin || hasActivePro(account || {});

    const {
      defaultModelName,
      llmBaseUrl,
      llmProvider,
      llmApiKey,
      enableTavilySearch,
      tavilyApiKey,
      tavilySearchDepth,
      enableSerperSearch,
      serperApiKey,
      defaultReasoningDepth,
      defaultReportTone,
      defaultReportLanguage,
      defaultIsPublic,
      defaultEnableCharts,
      modelSource,
      defaultPlatformModelConfigId,
      rssFeedConfig,
    } = body;
    const safeReportTone = defaultReportTone === undefined ? undefined : normalizeReportTone(defaultReportTone);
    const safeReasoningDepth = normalizeThinkingDepth(defaultReasoningDepth);
    const safeReportLanguage = VALID_REPORT_LANGUAGES.has(defaultReportLanguage) ? defaultReportLanguage : 'zh-CN';
    const requestedPlatformModelId = String(defaultPlatformModelConfigId || '').trim().slice(0, 120);
    let validPlatformModel = requestedPlatformModelId
      ? await prisma.platformModelConfig.findFirst({ where: { id: requestedPlatformModelId, archivedAt: null, isEnabled: true, isVisibleToUsers: true, supportsAnalysis: true } })
      : null;
    if (!validPlatformModel && modelSource !== 'custom') {
      validPlatformModel = await prisma.platformModelConfig.findFirst({
        where: {
          archivedAt: null,
          isEnabled: true,
          isVisibleToUsers: true,
          supportsAnalysis: true,
          isDefault: true,
        },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      }) || await prisma.platformModelConfig.findFirst({
        where: {
          archivedAt: null,
          isEnabled: true,
          isVisibleToUsers: true,
          supportsAnalysis: true,
        },
        orderBy: [{ isRecommended: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
      });
    }
    if (modelSource !== 'custom' && !validPlatformModel) {
      return NextResponse.json({ error: '当前没有可用的平台模型，请联系管理员。' }, { status: 400 });
    }
    const trimmedApiKey = typeof llmApiKey === 'string' ? llmApiKey.trim() : '';
    const trimmedTavilyApiKey = typeof tavilyApiKey === 'string' ? tavilyApiKey.trim() : '';
    const trimmedSerperApiKey = typeof serperApiKey === 'string' ? serperApiKey.trim() : '';
    const safeTavilyDepth = VALID_TAVILY_DEPTHS.has(tavilySearchDepth) ? tavilySearchDepth : 'basic';
    const hasOwnApiUpdate = Boolean(
      trimmedApiKey ||
      trimmedTavilyApiKey ||
      trimmedSerperApiKey || body.searchProvider !== undefined || Boolean(body.deepseekApiKey) || body.clearDeepseekApiKey === true
    );
    const hasRssConfigUpdate = rssFeedConfig !== undefined;
    const normalizedRssFeedConfig = normalizeRssSourceConfig(rssFeedConfig);
    if (!canUseOwnApi && (hasOwnApiUpdate || hasRssConfigUpdate)) {
      return NextResponse.json({
        error: '自定义模型、搜索与 RSS 仅对有效 Pro 专业权益开放。',
      }, { status: 403 });
    }
    const safeModelName = String(defaultModelName || '').trim() || process.env.OPENAI_MODEL_DEFAULT || 'gpt-4o';
    if (llmProvider !== undefined && !personalModelProviders.some(provider => provider === llmProvider)) {
      return NextResponse.json({ error: '不支持的个人模型协议。' }, { status: 400 });
    }
    const safeProvider = personalModelProvider(llmProvider ?? currentSettings?.llmProvider);
    const providerChanged = safeProvider !== personalModelProvider(currentSettings?.llmProvider);
    const requestedBaseUrl = llmBaseUrl === undefined
      ? currentSettings?.llmBaseUrl
      : String(llmBaseUrl || '').trim();
    let safeLlmBaseUrl = requestedBaseUrl || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
    const shouldValidateCustomBaseUrl = canUseOwnApi && (
      modelSource === 'custom' || Boolean(trimmedApiKey) || llmBaseUrl !== undefined || providerChanged
    );
    if (shouldValidateCustomBaseUrl) {
      try {
        safeLlmBaseUrl = normalizeModelBaseUrl(safeLlmBaseUrl);
        assertPersonalModelEndpoint(safeLlmBaseUrl, safeProvider);
      } catch {
        return NextResponse.json({ error: '请输入不带凭据、查询参数或片段的模型接口地址。' }, { status: 400 });
      }
    }
    const endpointChanged = currentSettings && !sameModelBaseUrl(currentSettings.llmBaseUrl, safeLlmBaseUrl)
      && currentSettings.llmBaseUrl !== safeLlmBaseUrl;
    if (canUseOwnApi && currentSettings?.llmApiKeyEncrypted && !trimmedApiKey && (providerChanged || endpointChanged)) {
      return NextResponse.json({ error: '更换模型协议或接口地址时，请重新填写该接口的 API Key。' }, { status: 400 });
    }
    if (shouldValidateCustomBaseUrl) {
      try {
        await assertPublicOutboundUrl(safeLlmBaseUrl, { requireHttps: process.env.NODE_ENV === 'production' });
      } catch (error: any) {
        return NextResponse.json({ error: error?.message || '大模型接口地址不符合安全要求。' }, { status: 400 });
      }
    }

    const apiKeyUpdate = trimmedApiKey
      ? { llmApiKeyEncrypted: encryptSecret(trimmedApiKey) }
      : {};
    const tavilyApiKeyUpdate = trimmedTavilyApiKey
      ? { tavilyApiKeyEncrypted: encryptSecret(trimmedTavilyApiKey) }
      : {};
    const serperApiKeyUpdate = trimmedSerperApiKey
      ? { serperApiKeyEncrypted: encryptSecret(trimmedSerperApiKey) }
      : {};

    let deepseekUpdate = {};
    if (canUseOwnApi) {
      try { deepseekUpdate = deepseekSettingsUpdate(body, currentSettings); }
      catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : 'DeepSeek 设置无效。' }, { status: 400 }); }
    }

    const updatedSettings = currentSettings
      ? await prisma.userSettings.update({
        where: {
          userId,
          ...(canUseOwnApi ? { llmProvider: currentSettings.llmProvider, llmBaseUrl: currentSettings.llmBaseUrl, llmApiKeyEncrypted: currentSettings.llmApiKeyEncrypted } : {}),
        },
        data: {
        ...deepseekUpdate,
        ...(canUseOwnApi ? {
          defaultModelName: safeModelName,
          llmBaseUrl: safeLlmBaseUrl,
          llmProvider: safeProvider,
        } : {}),
        ...apiKeyUpdate,
        ...(canUseOwnApi ? {
          enableTavilySearch: Boolean(enableTavilySearch),
          tavilySearchDepth: safeTavilyDepth,
        } : {}),
        ...tavilyApiKeyUpdate,
        ...(canUseOwnApi ? {
          enableSerperSearch: Boolean(enableSerperSearch),
        } : {}),
        ...serperApiKeyUpdate,
        ...(canUseOwnApi && hasRssConfigUpdate ? { rssFeedUrlsJson: JSON.stringify(normalizedRssFeedConfig) } : {}),
        defaultReasoningDepth: safeReasoningDepth,
        defaultReportTone: safeReportTone,
        defaultReportLanguage: safeReportLanguage,
        defaultIsPublic,
        defaultEnableCharts,
        modelSource: canUseOwnApi && modelSource === 'custom' ? 'custom' : 'platform',
        defaultPlatformModelConfigId: validPlatformModel?.id || null,
        },
      })
      : await prisma.userSettings.create({ data: {
        userId,
        ...deepseekUpdate,
        defaultModelName: canUseOwnApi ? safeModelName : (process.env.OPENAI_MODEL_DEFAULT || 'gpt-4o'),
        llmProvider: canUseOwnApi ? safeProvider : 'openai_compatible',
        llmBaseUrl: canUseOwnApi ? safeLlmBaseUrl : (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1'),
        llmApiKeyEncrypted: canUseOwnApi && trimmedApiKey ? encryptSecret(trimmedApiKey) : null,
        enableTavilySearch: canUseOwnApi ? Boolean(enableTavilySearch) : false,
        tavilyApiKeyEncrypted: canUseOwnApi && trimmedTavilyApiKey ? encryptSecret(trimmedTavilyApiKey) : null,
        tavilySearchDepth: safeTavilyDepth,
        enableSerperSearch: canUseOwnApi ? Boolean(enableSerperSearch) : false,
        serperApiKeyEncrypted: canUseOwnApi && trimmedSerperApiKey ? encryptSecret(trimmedSerperApiKey) : null,
        defaultReasoningDepth: safeReasoningDepth,
        defaultReportTone: safeReportTone,
        defaultReportLanguage: safeReportLanguage,
        defaultIsPublic: defaultIsPublic !== undefined ? defaultIsPublic : false,
        defaultEnableCharts: defaultEnableCharts !== undefined ? defaultEnableCharts : true,
        modelSource: canUseOwnApi && modelSource === 'custom' ? 'custom' : 'platform',
        defaultPlatformModelConfigId: validPlatformModel?.id || null,
        rssFeedUrlsJson: canUseOwnApi && hasRssConfigUpdate ? JSON.stringify(normalizedRssFeedConfig) : '[]',
      } });

    if (isSuperAdmin && hasRssConfigUpdate) {
      await prisma.appSetting.upsert({
        where: { id: 'global' },
        update: { adminRssFeedIdsJson: JSON.stringify(normalizedRssFeedConfig) },
        create: { id: 'global', adminRssFeedIdsJson: JSON.stringify(normalizedRssFeedConfig) },
      });
      await cacheDel(CACHE_KEYS.appSetting);
    }

    return NextResponse.json({ ...withSafeModelFields(updatedSettings), canUseOwnApi });
  } catch (error: any) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2025'].includes(error.code)) {
      return NextResponse.json({ error: '设置已变更，请刷新后重试。' }, { status: 409 });
    }
    console.error('PATCH settings error:', error);
    return NextResponse.json({ error: '更新设置失败' }, { status: 500 });
  }
}
