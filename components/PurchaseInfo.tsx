'use client';

import { useUiLanguage } from '@/components/LanguageProvider';
import { ButtonLink } from '@/components/ui/controls';
import type { ProductDefinition } from '@/lib/product-catalog';

type Props = { supportEmail?: string } & (
  | { page: 'pricing'; products: ProductDefinition[] }
  | { page: 'terms' | 'privacy'; products?: never }
);

export default function PurchaseInfo({ page, products, supportEmail }: Props) {
  const { language } = useUiLanguage();
  const zh = language.startsWith('zh');
  const text = (chinese: string, english: string) => zh ? chinese : english;
  const headings = {
    pricing: text('观隅套餐价格', 'Guanyu pricing'),
    terms: text('观隅服务条款', 'Guanyu terms of service'),
    privacy: text('观隅隐私政策', 'Guanyu privacy policy'),
  };
  const format = (amount: number, currency: 'CNY' | 'USD') => new Intl.NumberFormat(language, { style: 'currency', currency, currencyDisplay: 'code' }).format(amount);

  return <>
    <h1 className="ui-page-title">{headings[page]}</h1>
    {page === 'pricing' && <>
      <p>{text('观隅用 AI 辅助审视新闻叙事、比较报道并整理核验线索。点数用于站内分析和追问。套餐一次性购买，无自动续费。', 'Guanyu uses AI to help you examine news narratives, compare coverage, and review sources. Credits cover analyses and follow-up questions in Guanyu. Packs are one-time purchases with no automatic renewal.')}</p>
      <ul className="grid gap-4 sm:grid-cols-2">
        {products.map(product => <li key={product.id} className="space-y-2 border-t border-[var(--color-border)] pt-4">
          <h2 className="ui-panel-title">{product.name[zh ? 'zh-CN' : 'en-US']}</h2>
          <p>{product.credits} {text('点', 'credits')}{product.proAccessDays > 0 && ` · ${product.proAccessDays} ${text('天 Pro', 'days of Pro')}`}</p>
          <p className="tabular-nums">{format(product.prices.CNY, 'CNY')} · {format(product.prices.USD, 'USD')}</p>
        </li>)}
      </ul>
      <p>{text(
        '从观隅账户发起 Creem 付款（包括在 Creem 结账页选择支付宝），付款确认后点数和套餐权益自动到账。Creem 会在结账时显示适用税费。直接扫支付宝个人收款码付款后，请在观隅收银台提交付款流水号，等待人工核对。',
        'When you start checkout from your Guanyu account and pay through Creem, your credits and pack benefits are added automatically once payment is confirmed. This includes using Alipay in Creem checkout, where any applicable taxes are shown. If you pay directly by scanning the personal Alipay QR code, return to Guanyu checkout and submit your transaction reference for manual review.',
      )}</p>
      <ButtonLink href="/account" variant="primary">{text('前往账户选购', 'Browse packs in your account')}</ButtonLink>
    </>}
    {page === 'terms' && <>
      <section className="space-y-2">
        <h2 className="ui-panel-title">{text('使用观隅', 'Using Guanyu')}</h2>
        <p>{text('观隅的分析报告提供来源与核验线索，请结合原文和证据判断。涉及推断的内容需结合更多来源验证，不应直接视为事实。请仅提交有权使用的内容，并遵守适用法律和来源的使用条款。', 'Guanyu reports offer sources and leads for verification. Review the original articles and evidence before relying on a report. Check inferences against additional sources before treating them as facts. Submit only material you have permission to use and follow applicable law and the source’s terms.')}</p>
      </section>
      <section className="space-y-2">
        <h2 className="ui-panel-title">{text('购买与交付', 'Purchases and delivery')}</h2>
        <p>{text('购买前请核对价格、币种和权益。点数用于购买账号的站内功能，Pro 从订单确认时起计。Creem 收取美元订单款项并提供收据。', 'Review the price, currency, and benefits before paying. Credits are for in-app use on the purchasing account, and Pro starts when your order is confirmed. Creem collects US dollar payments and issues the receipt.')}</p>
        <a className="underline underline-offset-4" href="https://www.creem.io/buyer-terms">{text('Creem 买家条款', 'Creem buyer terms')}</a>
      </section>
      <section className="space-y-2">
        <h2 className="ui-panel-title">{text('退款与付款支持', 'Refunds and billing support')}</h2>
        <p>{text('如遇重复扣款、权益未到账或需要退款，请保存观隅订单号与付款凭证。Creem 订单可通过收据中的买家支持入口提交请求。退款适用购买时的支付条款和当地消费者权益规则。', 'Keep your Guanyu order number and receipt for duplicate charges, missing access, or refund requests. For Creem orders, use the buyer support link in your receipt. Refunds are subject to the payment terms at purchase and applicable consumer rights.')}</p>
      </section>
    </>}
    {page === 'privacy' && <>
      <section className="space-y-2">
        <h2 className="ui-panel-title">{text('我们处理的数据', 'Data we process')}</h2>
        <p>{text('观隅处理账号邮箱、登录和偏好设置、用户提交的分析材料及报告、用量记录，以及购买与付款凭证信息，用于提供服务、管理账号和核对订单。我们也使用会话 Cookie 和基础访问统计维持登录、保护服务并了解使用情况。', 'Guanyu processes account email addresses, login and preference data, submitted material and reports, usage records, and order and payment references to provide the service and reconcile purchases. Session cookies and basic traffic metrics support sign-in, security, and service measurement.')}</p>
      </section>
      <section className="space-y-2">
        <h2 className="ui-panel-title">{text('服务提供方', 'Service providers')}</h2>
        <p>{text('用于分析的内容可能发送给该任务所用的 AI 模型和搜索服务。托管、数据存储和邮件提供方处理提供相应服务所需的信息。在 Creem 收银台填写的卡片和账单资料由 Creem 处理，观隅使用订单号和收据编号核对付款。', 'Material used in an analysis may be sent to the AI model and search service used for that task. Hosting, storage, and email providers process data needed for their services. Creem processes card and billing details entered at its checkout. Guanyu uses order and receipt numbers to reconcile payments.')}</p>
        <a className="underline underline-offset-4" href="https://www.creem.io/privacy">{text('Creem 隐私政策', 'Creem privacy policy')}</a>
      </section>
      <section className="space-y-2">
        <h2 className="ui-panel-title">{text('管理你的数据', 'Managing your data')}</h2>
        <p>{text('登录后可在账户设置查看数据导出与账号删除选项。若需处理 Creem 保存的账单资料，可通过 Creem 的买家支持入口联系。', 'Sign in and open your account settings for data export and account deletion options. For billing data held by Creem, contact its buyer support team.')}</p>
      </section>
    </>}
    {supportEmail && <p className="[overflow-wrap:anywhere]">
      {text('观隅客服', 'Guanyu support')} · <a className="underline underline-offset-4" href={`mailto:${supportEmail}`}>{supportEmail}</a>
    </p>}
  </>;
}
