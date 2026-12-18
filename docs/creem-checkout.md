# Creem 收款配置

观隅通过 Creem 托管页面收取美元订单。启用自动确认后，Creem 通知观隅确认收款并发放点数和 Pro 权益。

## 个人卖家和商品

1. 使用本人的邮箱创建 [Creem 账号](https://creem.io/)，开设 Guanyu 商店。先在 [Test Mode](https://docs.creem.io/getting-started/test-mode) 创建下表中的两个商品。选择一次性付款、美元定价，税费另计。
2. 在 **Balance → Payout Account** 以个人身份填写真实身份和税务居民资料。中国大陆个人的提现方式见 [Creem 提现说明](https://docs.creem.io/merchant-of-record/finance/payouts)。
3. [正式审核](https://docs.creem.io/merchant-of-record/account-reviews/account-reviews) 需要可访问的自有域名、公开的价格及政策页面、真实并可联系的客服邮箱。`*.vercel.app` 可以用于测试，Creem 公开规则不接受该类共享子域名进行正式审核。网站和 Creem 收据使用同一个客服邮箱。

| Creem 商品名称 | 美元税前价格 | 交付内容 |
| --- | ---: | --- |
| Guanyu Starter Credits | $3.99 | 30 点观隅站内用量 |
| Guanyu Pro Credits | $8.99 | 80 点观隅站内用量和 30 天 Pro |

商店介绍可使用以下内容。

> Guanyu is a web app that helps readers examine news claims, compare coverage, and review sources with AI-assisted analysis. We sell one-time packages of usage credits for analysis and follow-up questions within Guanyu. The Pro package adds 30 days of Pro access. Neither package auto-renews. Customers sign in to Guanyu to receive and use their purchase.

## 启用自动到账

1. 核对两个商品均为一次性付款、美元定价、税费另计，价格与上表一致。此流程按原价自动核对，两个商品要使用固定价格并保持无折扣。
2. 将商品的 **Share** 链接填入 `CREEM_STARTER_CREDITS_URL` 和 `CREEM_PRO_CREDITS_URL`。正式模式用 `https://www.creem.io/payment/prod_…`，并设置 `CREEM_TEST_MODE=false`。测试模式用 `https://www.creem.io/test/payment/prod_…` 和 `CREEM_TEST_MODE=true`。测试部署需使用独立数据库和同属测试模式的凭据。
3. 部署带有回调端点的版本。在对应商店和模式下创建 [Creem Webhook](https://docs.creem.io/code/webhooks)，选择 `checkout.completed`。正式回调地址是 `https://guanyunews.top/api/billing/webhooks/creem`。测试模式使用测试部署的 HTTPS 地址，确保 Creem 能访问该端点。
4. 在同一个部署环境内设置 `CREEM_API_KEY` 和 `CREEM_WEBHOOK_SECRET` 后重新部署。Creem 使用 `NEXTAUTH_URL` 对应的观隅地址作为付款完成后的返回目标。测试与正式环境分别配置 API 密钥与回调签名密钥。
5. 在测试模式为 Starter 和 Pro 各完成一笔付款。核对返回观隅后状态变为「已到账」，分别增加 30 点和 80 点，Pro 额外增加 30 天。通过 Creem 后台检查回调返回 HTTP 200，可重发同一个事件并确认账户余额和到期日维持正确。

配置就绪后，新订单使用 [Creem Checkout API](https://docs.creem.io/api-reference/endpoint/create-checkout) 创建并绑定结账会话。付款返回页自动刷新订单状态。收到签名回调后，服务端核对环境、会话、商品、币种、税前小计及实付总额，再在同一数据库事务里记录收款并发放权益。即使买家付款后关闭页面，异步回调也能完成发放。

若回调投递失败，可在 Creem 控制台查看状态、修复配置并重发。若价格或付款信息不符，使用对应的真实交易查明差异。Creem 回调里订单金额使用商品定价币种，买家的实际扣款币种可能由 Creem 转换。

未启用自动确认时创建的订单仍使用凭证核对。核对这类订单时，在 Creem 后台确认对应收据的订单号、套餐、税前金额、币种、买家邮箱和实际付款状态。

若 Creem 结账页向买家展示支付宝，该笔付款也通过上述回调到账。观隅内单独展示的支付宝个人码用于人民币收款，继续使用交易号人工核对。 [Creem 支付方式](https://www.creem.io/blog/introducing-creem-2-0)

`GUANYU_SUPPORT_EMAIL` 用于官网和政策页，需与 Creem 店铺和付款收据上的客服邮箱一致。
