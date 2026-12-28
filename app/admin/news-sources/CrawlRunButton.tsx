'use client';

import { useActionState } from 'react';
import { Button } from '@/components/ui/controls';

export type CrawlFeedback = { message: string };

export default function CrawlRunButton({ run }: { run: () => Promise<CrawlFeedback> }) {
  const [result, submit, pending] = useActionState(() => run(), { message: '' });
  return <form action={submit} className="flex flex-wrap items-center gap-3">
    <Button type="submit" variant="secondary" disabled={pending}>{pending ? '正在采集…' : '运行一批正文采集'}</Button>
    {result.message && <p role="status" className="text-sm text-[var(--color-text-muted)]">{result.message}</p>}
  </form>;
}
