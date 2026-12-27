import { expireUnpaidOrders } from '@/lib/expire-orders';
import { dispatchAnalyzeJobs } from '@/lib/analyze-job';
import { dispatchQueuedEmails } from '@/lib/email';
import { runNewsCrawl } from '@/lib/news-crawl-worker';
import { recoverExpiredServiceOperations } from '@/lib/service-operation';

export function startBackgroundWorker() {
  let nextNewsCrawl = 0;
  async function tick() {
    try {
      const tasks: Promise<unknown>[] = [dispatchAnalyzeJobs(1), dispatchQueuedEmails(), recoverExpiredServiceOperations(), expireUnpaidOrders()];
      if (Date.now() >= nextNewsCrawl) {
        nextNewsCrawl = Date.now() + 60 * 60_000;
        void runNewsCrawl().catch(() => {
          nextNewsCrawl = Date.now() + 5 * 60_000;
          console.error('[background-worker] news crawl failed');
        });
      }
      const results = await Promise.allSettled(tasks);
      if (results.some(result => result.status === 'rejected')) console.error('[background-worker] work cycle failed');
    } finally {
      setTimeout(() => void tick(), 15_000).unref();
    }
  }

  setTimeout(() => void tick(), 1_000).unref();
}
