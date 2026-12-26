'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import Header from '@/components/Header';
import { useUiLanguage } from '@/components/LanguageProvider';
import { ActionLink, Button, ButtonLink, Input, Panel } from '@/components/ui/controls';
import { formatOrderStatus } from '@/lib/account-display';
import type { CheckoutOrder } from '@/lib/checkout';
import { checkoutCountdown, useCheckoutCountdown } from './CheckoutCountdown';
import { checkoutDeadline, CHECKOUT_PENDING, CHECKOUT_EXPIRED } from '@/lib/order-expiration';
import { PRODUCT_CATALOG } from '@/lib/product-catalog';

type Checkout = {
  order: Omit<CheckoutOrder, 'createdAt' | 'paidAt' | 'fulfilledAt' | 'confirmedAt'> & { productId: string; createdAt: string };
  automaticPayment?: boolean;
  channel: { kind: 'hosted'; url: string } | { kind: 'qr' } | null;
};

export default function SecureCheckout({ id, returnedFromCreem }: { id: string; returnedFromCreem: boolean }) {
  const { language } = useUiLanguage();
  const zh = language.startsWith('zh');
  const text = (chinese: string, english: string) => zh ? chinese : english;
  const endpoint = `/api/billing/orders/${encodeURIComponent(id)}`;
  const [checkout, setCheckout] = useState<Checkout | null>(null);
  const [unauthenticated, setUnauthenticated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [reference, setReference] = useState('');
  const [showQr, setShowQr] = useState(false);
  const [qrFailed, setQrFailed] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async (signal?: AbortSignal, background = false) => {
    if (!background) {
      setLoading(true);
      setError('');
      setShowQr(false);
      setQrFailed(false);
    }
    try {
      const response = await fetch(endpoint, { cache: 'no-store', signal });
      if (signal?.aborted) return;
      if (background && !response.ok && response.status !== 401) return;
      setUnauthenticated(response.status === 401);
      if (!response.ok) {
        setCheckout(null);
        if (response.status === 401) return;
        if (response.status === 404) {
          setError(zh ? '找不到这笔订单。' : 'This order could not be found.');
          return;
        }
        throw new Error();
      }
      const data: Checkout = await response.json();
      if (!signal?.aborted) setCheckout(current => current?.order.status === 'FULFILLED' ? current : data);
    } catch {
      if (!background && !signal?.aborted) setError(zh ? '暂时无法读取订单，请刷新重试。' : 'Could not load the order. Please try again.');
    } finally {
      if (!background && !signal?.aborted) setLoading(false);
    }
  }, [endpoint, zh]);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function submitPayment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const response = await fetch(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'submitPayment', reference }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(zh ? data.error : 'Could not submit payment. Check the reference or refresh the order.');
      setCheckout(current => current && { channel: null, order: { ...current.order, status: data.status } });
      setReference('');
      setShowQr(false);
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : text('付款信息提交失败，请重试。', 'Could not submit payment. Please retry.'));
    } finally {
      setSubmitting(false);
    }
  }

  const order = checkout?.order;
  const channel = checkout?.channel;
  const pending = order?.status === CHECKOUT_PENDING;
  const deadline = pending && order ? checkoutDeadline(order.createdAt).getTime() : null;
  const remaining = useCheckoutCountdown(deadline);
  const expired = order?.status === CHECKOUT_EXPIRED || (pending && remaining === 0);
  const awaitingPayment = pending && !expired;
  useEffect(() => {
    if (!pending || remaining !== 0) return;
    const controller = new AbortController();
    void load(controller.signal, true);
    return () => controller.abort();
  }, [pending, remaining, load]);
  const creem = order?.paymentMethod === 'creem';
  const automatic = checkout?.automaticPayment === true;
  const confirming = automatic && returnedFromCreem && Boolean(pending || order?.status === CHECKOUT_EXPIRED);
  useEffect(() => {
    if (!confirming) return;
    const controller = new AbortController();
    const until = Date.now() + 120_000;
    let timer = window.setTimeout(refresh, 3000);
    async function refresh() {
      await load(controller.signal, true);
      if (!controller.signal.aborted && Date.now() < until) timer = window.setTimeout(refresh, 3000);
    }
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [confirming, load]);
  const legacyPayPal = order?.paymentMethod === 'paypal_qr';
  const provider = creem ? 'Creem' : legacyPayPal ? 'PayPal' : text('支付宝', 'Alipay');
  const packageName = creem && !zh && (order.productId === 'STARTER' || order.productId === 'PRO')
    ? PRODUCT_CATALOG[order.productId].name['en-US']
    : order?.packageName;

  return <>
    <Header />
    <main id="main-content" className="workspace-content mx-auto max-w-2xl px-4">
      <Panel className="space-y-6" aria-busy={loading}>
        <h1 className="ui-page-title">{text('安全收银台', 'Secure checkout')}</h1>
        {loading && <p role="status">{text('正在读取订单…', 'Loading your order…')}</p>}
        {unauthenticated && <ButtonLink variant="primary" href="/login">{text('登录', 'Sign in')}</ButtonLink>}
        {unauthenticated && <p>{text('登录后可从「点数充值」查看订单。', 'After signing in, open Credit top-up to see your orders.')}</p>}
        {order && <>
          <dl className="space-y-2">
            <div className="flex flex-wrap justify-between gap-x-3"><dt>{text('套餐', 'Package')}</dt><dd>{packageName} · {order.points} {text('点', 'credits')}{order.proAccessDays > 0 && ` · Pro ${order.proAccessDays} ${text('天', 'days')}`}</dd></div>
            <div className="flex flex-wrap justify-between gap-x-3"><dt>{creem ? text('套餐价格（税前）', 'Package price before tax') : text('应付金额', 'Amount due')}</dt><dd className="font-semibold tabular-nums">{new Intl.NumberFormat(language, { style: 'currency', currency: order.currency, currencyDisplay: 'code' }).format(order.amountCents / 100)}</dd></div>
            <div className="flex flex-wrap justify-between gap-x-3"><dt>{text('付款方式', 'Payment method')}</dt><dd>{provider}</dd></div>
            <div className="flex flex-wrap justify-between gap-x-3"><dt>{text('订单号', 'Order number')}</dt><dd className="break-all tabular-nums">{order.id}</dd></div>
            <div className="flex flex-wrap justify-between gap-x-3"><dt>{text('订单状态', 'Status')}</dt><dd role="status" className="font-semibold">{formatOrderStatus(expired ? CHECKOUT_EXPIRED : order.status, language)}</dd></div>
          </dl>
          {awaitingPayment && remaining !== null && <p className="text-sm tabular-nums">
            {text('剩余付款时间', 'Time left to pay')} {checkoutCountdown(remaining)}
          </p>}
          {expired && <div className="space-y-2">
            <p role="status">{automatic
              ? text('付款入口已关闭。若已付款，请等待 Creem 确认后自动到账。', 'Checkout has expired. Any confirmed Creem payment will still be fulfilled.')
              : text('付款入口已关闭。若已付款，仍可提交交易凭证供核对。', 'Checkout has expired. If you already paid, submit the transaction reference below.')}</p>
            <ButtonLink href="/recharge" variant="primary">{text('重新下单', 'Start a new order')}</ButtonLink>
          </div>}
          {confirming && <p role="status" className="text-sm text-[var(--color-text-muted)]">
            {text('正在等待 Creem 确认付款。确认后权益会自动到账，你也可以稍后在「我的订单」查看。', 'Waiting for Creem to confirm your payment. Benefits will be added automatically. You can check My orders later.')}
          </p>}
          {automatic && order.status === 'FULFILLED' && <p className="text-sm text-[var(--color-success)]" role="status">
            {text('付款已确认，套餐权益已到账。', 'Payment confirmed. Your package benefits are ready.')}
          </p>}
          {awaitingPayment && !confirming && <>
            <section className="space-y-3 border-t border-[var(--color-border)] pt-4">
              <h2 className="ui-panel-title">{text('核对金额并付款', 'Review and pay')}</h2>
              {channel && <p className="text-sm text-[var(--color-text-muted)]">{automatic
                ? text('Creem 会显示含税总额并处理付款。付完会回到此页，付款确认后自动发放套餐权益。', 'Creem shows the total including any applicable tax and handles payment. You will return here after paying. Your benefits are added automatically once payment is confirmed.')
                : creem
                  ? text('Creem 将在新标签页处理付款并显示含税总额。请使用观隅账号的邮箱付款，完成后回到本页提交收据编号。', 'Creem opens in a new tab and shows the total including any applicable tax. Use your account email, then return here with your receipt number.')
                  : text(`请在${provider}核对实际收款方及金额。付款完成后，回到本页提交付款流水号。`, `Check the recipient and amount in ${provider}. After paying, return here with the transaction reference.`)}</p>}
              {channel?.kind === 'hosted' && <ActionLink variant="primary" href={channel.url} target={automatic ? undefined : '_blank'} rel="noopener noreferrer">{creem ? text('前往 Creem 付款', 'Pay with Creem') : text(`前往${provider}付款`, `Continue to ${provider}`)}</ActionLink>}
              {creem && channel && <nav aria-label={text('购买政策', 'Purchase policies')} className="flex flex-wrap gap-3 text-sm">
                <Link className="underline underline-offset-4" href="/terms">{text('服务条款与退款', 'Terms and refunds')}</Link>
                <Link className="underline underline-offset-4" href="/privacy">{text('隐私政策', 'Privacy policy')}</Link>
              </nav>}
              {channel?.kind === 'qr' && <Button variant="primary" onClick={() => { setShowQr(!showQr || qrFailed); setQrFailed(false); }} aria-expanded={showQr && !qrFailed}>{showQr && !qrFailed ? text('收起付款码', 'Hide payment code') : text(`显示${provider}付款码`, `Show ${provider} payment code`)}</Button>}
              {channel?.kind === 'qr' && showQr && !qrFailed &&
                // eslint-disable-next-line @next/next/no-img-element
                <img width={224} height={224} className="h-auto max-w-full" src={`${endpoint}/qr`} alt={text(`${provider}付款码`, `${provider} payment code`)} onError={() => setQrFailed(true)} />}
              {qrFailed && <p role="alert">{text('付款码未能加载，请重试。', 'The payment code could not be loaded. Try again.')}</p>}
              {!channel && <p role="status">{legacyPayPal
                ? text('PayPal 已停止接受新付款。已付款的订单仍可提交凭证，未付款可返回点数充值取消订单并选择其他方式。', 'PayPal payments have ended. Already paid? Submit your reference below. Otherwise, return to Credit top-up to cancel the order and choose another method.')
                : automatic
                  ? text('付款入口暂不可用。请稍后刷新订单状态。', 'Payment is temporarily unavailable. Check the order status again later.')
                  : text('此订单的付款入口暂不可用。已付款仍可提交凭证编号。', 'Payment is unavailable for this order. If you already paid, you can submit your payment reference.')}</p>}
            </section>
          </>}
          {!automatic && ((awaitingPayment && !confirming) || expired) && <form onSubmit={submitPayment} className="space-y-3 border-t border-[var(--color-border)] pt-4">
              <h2 className="ui-panel-title">{text('提交付款凭证', 'Submit payment reference')}</h2>
              <label className="block"><span className="ui-field-label">{creem ? text('Creem 收据编号', 'Creem receipt number') : text('付款平台交易号', 'Provider transaction ID')}</span><Input required minLength={8} maxLength={64} pattern={creem ? '[A-Za-z0-9_\\-]{8,64}' : '[A-Za-z0-9\\-]{8,64}'} autoComplete="off" value={reference} onChange={event => setReference(event.target.value)} /></label>
              <p className="text-sm text-[var(--color-text-muted)]">{creem
                ? text('编号见 Creem 确认邮件或收据。管理员核对后发放点数和 Pro 权益。', 'Find the number in your Creem confirmation email or receipt. Credits and Pro access are delivered after review.')
                : text('在付款平台的交易详情中查看。管理员核对收款后，点数和权益才会到账。', 'Find this ID in the provider’s transaction details. Credits and benefits are delivered after manual verification.')}</p>
              <Button type="submit" busy={submitting}>{submitting ? text('正在提交…', 'Submitting…') : text('提交核对', 'Submit for review')}</Button>
            </form>}
          {order.status === 'PAYMENT_SUBMITTED' && <p className="text-sm text-[var(--color-text-muted)]">{text('付款凭证已提交。管理员核对收款后可在此查看到账状态。', 'Your reference was submitted. Check here for fulfillment after manual verification.')}</p>}
        </>}
        {error && <p role="alert" className="text-sm text-[var(--color-danger)]">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <ButtonLink href="/recharge" variant="ghost">{text('返回点数充值与订单', 'Back to credits and orders')}</ButtonLink>
          {!unauthenticated && <Button disabled={loading || submitting} onClick={() => void load()}>{text('刷新订单状态', 'Refresh order status')}</Button>}
        </div>
      </Panel>
    </main>
  </>;
}
