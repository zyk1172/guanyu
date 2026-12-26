'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Header from './Header';
import OrderHistory from './OrderHistory';
import { useUiLanguage } from './LanguageProvider';
import { Button, Panel } from './ui/controls';
import { formatCreditCents } from '@/lib/platform-model-core.mjs';
import type { CheckoutPaymentMethod, ProductId } from '@/lib/product-catalog';

type PackageQuote = { productId: ProductId; amountCents: number; currency: string; available: boolean };
type RechargeQuote = { creditBalance: number; pro: { active: boolean; expiresAt: string | null }; packages: { alipay: PackageQuote[]; creem: PackageQuote[] } };

export default function RechargeWorkspace() {
  const { language, t } = useUiLanguage();
  const zh = language.startsWith('zh');
  const label = (chinese: string, english: string) => zh ? chinese : english;
  const router = useRouter();
  const [quote, setQuote] = useState<RechargeQuote>();
  const [error, setError] = useState('');
  const [tryAgain, setTryAgain] = useState(0);
  const [quoteFailed, setQuoteFailed] = useState(false);
  const [productId, setProductId] = useState<ProductId>('STARTER');
  const [paymentMethod, setPaymentMethod] = useState<CheckoutPaymentMethod>('alipay_qr');
  const [submitting, setSubmitting] = useState(false);
  const request = useRef<{ selection: string; id: string } | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    const abort = new AbortController();
    fetch('/api/billing/status', { cache: 'no-store', signal: abort.signal })
      .then(async response => {
        if (!response.ok) throw new Error('billing unavailable');
        const state = await response.json();
        if (!abort.signal.aborted) setQuote(state);
      })
      .catch(() => { if (!abort.signal.aborted) setQuoteFailed(true); });
    return () => abort.abort();
  }, [tryAgain]);

  const pack = quote?.packages[paymentMethod === 'creem' ? 'creem' : 'alipay'].find(item => item.productId === productId);
  async function checkout() {
    if (inFlight.current || !pack?.available) return;
    const selection = `${productId}:${paymentMethod}`;
    if (request.current?.selection !== selection) request.current = { selection, id: crypto.randomUUID() };
    inFlight.current = true;
    setSubmitting(true);
    setError('');
    try {
      const response = await fetch('/api/billing/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productId, paymentMethod, clientRequestId: request.current.id }),
      });
      const data = await response.json();
      if (!response.ok || !data.id) {
        if (data.code === 'ORDER_EXPIRED') request.current = null;
        throw new Error(zh && data.error ? data.error : t('order.createFailed'));
      }
      request.current = null;
      router.push('/checkout/' + encodeURIComponent(data.id));
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : t('order.createFailed'));
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return <main className="workspace-page">
    <Header />
    <div id="main-content" tabIndex={-1} className="workspace-container space-y-6 py-6 sm:py-8">
      <h1 className="ui-page-title">{t('nav.recharge')}</h1>
      <Panel className="space-y-4">
        <h2 className="ui-panel-title">{t('account.buyCredits')}</h2>
        {quoteFailed ? <div role="alert" className="flex flex-wrap items-center gap-2">
          <p>{label('暂时无法读取点数和套餐。', 'Credits and plans are temporarily unavailable.')}</p>
          <Button onClick={() => { setQuoteFailed(false); setTryAgain(n => n + 1); }}>{label('重试', 'Retry')}</Button>
        </div> : !quote ? <p role="status">{label('正在加载套餐…', 'Loading plans…')}</p> : <>
          <dl className="flex flex-wrap gap-x-8 gap-y-3 text-sm">
            <div>
              <dt className="text-[var(--color-text-muted)]">{t('account.credits')}</dt>
              <dd className="font-semibold tabular-nums">{formatCreditCents(Math.round(quote.creditBalance * 100))} {label('点', 'credits')}</dd>
            </div>
            {quote.pro.active && <div>
              <dt className="text-[var(--color-text-muted)]">{t('billing.proActive')}</dt>
              <dd>{quote.pro.expiresAt ? new Date(quote.pro.expiresAt).toLocaleDateString(language) : 'Pro'}</dd>
            </div>}
          </dl>
          <div className="grid gap-2 sm:grid-cols-2" role="group" aria-label={label('点数套餐', 'Credit packages')}>
            <Button variant="choice" aria-pressed={productId === 'STARTER'} disabled={submitting} onClick={() => setProductId('STARTER')}>
              <span><strong>{t('billing.starter')}</strong><br />{t('billing.starterDesc')}</span>
            </Button>
            <Button variant="choice" aria-pressed={productId === 'PRO'} disabled={submitting} onClick={() => setProductId('PRO')}>
              <span><strong>{t('billing.pro')}</strong><br />{t('billing.proDesc')}</span>
            </Button>
          </div>
          <div className="space-y-2">
            <p className="ui-label">{t('account.paymentMethod')}</p>
            <div className="flex flex-wrap gap-2" role="group" aria-label={t('account.paymentMethod')}>
              <Button variant="choice" aria-pressed={paymentMethod === 'alipay_qr'} disabled={submitting} onClick={() => setPaymentMethod('alipay_qr')}>{t('account.alipay')}</Button>
              <Button variant="choice" aria-pressed={paymentMethod === 'creem'} disabled={submitting} onClick={() => setPaymentMethod('creem')}>{t('account.creem')}</Button>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p>{paymentMethod === 'creem' ? t('account.priceBeforeTax') : t('account.paymentAmount')} {pack &&
              <strong className="tabular-nums">{new Intl.NumberFormat(language,{ style: 'currency', currency: pack.currency }).format(pack.amountCents / 100)}</strong>}</p>
            <Button variant="primary" onClick={checkout} disabled={!pack?.available} busy={submitting}>
              {submitting ? t('order.creatingButton') : label('前往安全收银台', 'Go to secure checkout')}
            </Button>
          </div>
          {pack && !pack.available && <p role="status">{label('该付款方式暂不可用。', 'This payment method is unavailable.')}</p>}
          {error && <p role="alert" className="text-sm text-[var(--color-danger)]">{error}</p>}
        </>}
      </Panel>
      <OrderHistory />
    </div>
  </main>;
}
