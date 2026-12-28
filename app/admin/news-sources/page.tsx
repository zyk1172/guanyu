import Link from 'next/link';
import { revalidatePath } from 'next/cache';
import { AccessError, reserveAccessAttempt } from '@/lib/access';
import { runNewsCrawl } from '@/lib/news-crawl-worker';
import CrawlRunButton from './CrawlRunButton';
import NewsPushSettings from './NewsPushSettings';
import { getNewsPushStates } from '@/lib/news-push-settings';
import { getArticleCrawlHealth } from '@/lib/article-crawl';
import { requireAdminPage } from '@/lib/page-auth';
import { getAdminRssSources, getRssHealth } from '@/lib/rss-service';

const labels: Record<string, string> = {
  'rate-limited': '上游限流',
  restricted: '上游限制访问',
  timeout: '连接超时',
  empty: '没有条目',
  'format-error': '格式异常',
  'http-error': '上游 HTTP 异常',
  'network-error': '网络错误',
  'network-or-http-error': '网络或 HTTP 错误',
  busy: '采集繁忙',
  'invalid-policy': '采集范围配置错误',
  'robots-unavailable': '无法确认 robots.txt',
  'robots-or-policy-denied': 'robots.txt 或许可范围未放行',
  ARTICLE_ACCESS_BLOCKED: '正文访问受限',
  ARTICLE_BODY_MISSING: '正文提取为空',
  NOT_NEWS_ARTICLE: '页面无法确认为新闻正文',
  'up-to-date': '已有缓存或等待重试',
  success: '已更新',
};

function displayTime(value?: string | null) {
  return value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'UTC', timeZoneName: 'short' }) : '—';
}

export const maxDuration = 90;

async function runCollection() {
  'use server';
  const { user } = await requireAdminPage();
  try {
    await reserveAccessAttempt('manual-news-crawl', user.id, 3, 10 * 60_000);
    const result = await runNewsCrawl();
    if (!result.enabled) return { message: '请先配置获准采集的发布者域名。' };
    if (result.status === 'already-run') return { message: '本小时已有采集任务，请查看来源状态或稍后再试。' };
    if (result.status === 'no-candidates') return { message: '近 48 小时内没有匹配授权域名的候选新闻。请检查订阅或推送来源。' };
    revalidatePath('/admin/news-sources');
    return { message: '检查 ' + result.hosts + ' 个域名，尝试读取 ' + result.attempted + ' 篇，缓存 ' + result.saved + ' 篇正文。' };
  } catch (error) {
    return { message: error instanceof AccessError ? error.message : '采集暂时无法执行，请稍后重试。' };
  }
}

export default async function NewsSourceHealthPage() {
  await requireAdminPage();
  const [chinese, english, crawl, push] = await Promise.all([
    getAdminRssSources('zh-CN').then(getRssHealth),
    getAdminRssSources('en-US').then(getRssHealth),
    getArticleCrawlHealth(),
    getNewsPushStates(),
  ]);
  return <main className="mx-auto max-w-5xl space-y-8 px-4 py-8">
    <Link href="/admin">返回管理</Link>
    <h1 className="text-2xl font-semibold">新闻源与推送</h1>
    <NewsPushSettings states={push} />
    {([['中文订阅', chinese], ['英文订阅', english]] as const).map(([title, sources]) =>
      <section className="space-y-3" key={title}>
        <h2 className="text-lg font-semibold">{title}</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead><tr><th scope="col">新闻源</th><th scope="col">最近检查</th><th scope="col">最近成功</th><th scope="col">最新稿件</th><th scope="col">状态</th></tr></thead>
            <tbody>{sources.map(source => <tr key={source.id}>
              <th scope="row" className="py-2 pr-3">{source.name}</th>
              <td className="pr-3">{displayTime(source.checkedAt)}</td>
              <td className="pr-3">{displayTime(source.lastSuccess)}</td>
              <td className="pr-3">{displayTime(source.latestArticle)}</td>
              <td>{source.failure ? labels[source.failure] || '读取异常' : source.lastSuccess ? '已更新' : '等待检查'}
                {source.retryAt && source.retryAt > Date.now() && <div>暂停至 {displayTime(new Date(source.retryAt).toISOString())}</div>}
              </td>
            </tr>)}</tbody>
          </table>
        </div>
      </section>)}
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">授权正文采集</h2>
      {crawl.length > 0 && <CrawlRunButton run={runCollection} />}
      {crawl.length ? <ul className="space-y-2">{crawl.map(({ host, result, pausedUntil }) =>
        <li key={host}>{host} · {result ? labels[result.code] || '读取异常' : '等待检查'}
          {result && <> · {displayTime(result.checkedAt)}</>}
          {pausedUntil && <> · 暂停至 {displayTime(pausedUntil)}</>}
        </li>)}</ul> : <p>尚未配置授权采集域名。</p>}
    </section>
  </main>;
}
