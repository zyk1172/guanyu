import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { runNewsCrawl } from '@/lib/news-crawl-worker';

export const runtime = 'nodejs';
export const maxDuration = 90;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: '未配置调度凭据。' }, { status: 503 });
  const expected = Buffer.from('Bearer ' + secret);
  const supplied = Buffer.from(request.headers.get('authorization') || '');
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return NextResponse.json({ error: '无权执行采集任务。' }, { status: 403 });
  }
  try {
    const result = await runNewsCrawl();
    console.info('[news-crawl]', JSON.stringify(result));
    return NextResponse.json(result);
  } catch {
    console.warn('[news-crawl] scheduled run failed');
    return NextResponse.json({ error: '新闻采集任务暂时无法执行。' }, { status: 503 });
  }
}
