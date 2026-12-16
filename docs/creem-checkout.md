# Creem 收款配置

观隅通过 Creem 托管页面收取美元订单。用户在观隅创建订单、前往 Creem 付款，再返回提交 Creem 收据编号。观隅管理员核实交易后发放用量与 Pro。人民币订单继续通过支付宝处理。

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

## 付款链接和核对

从对应 Creem 商品的 **Share** 复制[完整付款链接](https://docs.creem.io/features/checkout/checkout-link)，填入部署环境的 `CREEM_STARTER_CREDITS_URL` 与 `CREEM_PRO_CREDITS_URL`。正式环境使用 `https://www.creem.io/payment/prod_…`。测试环境设置 `CREEM_TEST_MODE=true`，使用 `https://www.creem.io/test/payment/prod_…`。分别检查链接对应本商店的正确商品、美元价格、税费方式及一次性付款类型。缺少有效链接的套餐不能用 Creem 下单。

`GUANYU_SUPPORT_EMAIL` 用于网站的定价和政策页。配置商店、收据和网站时使用同一个有效客服邮箱。验证环境和正式环境的各项配置独立设置。

用户点击付款时，观隅服务端通过分享链接创建 Creem 结账会话，在 `metadata[guanyu_order_id]` 中附带观隅订单号，再将浏览器直接跳转到 `www.creem.io` 上的对应结账页面。

核对时在 Creem 后台打开该收据对应的交易，确认商店、付款状态、观隅订单号、购买套餐、税前金额、币种和买家邮箱一致。通过 Creem 的结账记录或 API 查看订单元数据。按税前小计对账，Creem 根据买家所在地另计适用税费。仅确认实际已付款且未退款或拒付的交易。付款成功页面、截图和用户填写的编号供查单使用。

在测试部署先按用户流程核对商品、金额、收款确认与权益发放。正式审核通过后，换成正式商品的链接，再对照 Creem 和观隅确认首笔实际订单。
