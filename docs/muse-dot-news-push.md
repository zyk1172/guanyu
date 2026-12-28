# Muse / Dot 推送观隅新闻

将下面整段作为 Muse 或 Dot 的任务指令。任务运行器需支持 HTTPS POST，或者能通过其本地工具安全执行 HTTP 请求。

~~~text
任务：把符合发布条件的近期新闻推送给观隅。

配置
- PROVIDER 填 muse 或 dot，只填当前运行器自己的名称。
- 新闻目的地固定为 https://guanyunews.top/api/news/ingest/{PROVIDER}。
- 从此运行器的密钥管理读取 GUANYU_NEWS_PUSH_TOKEN。禁止在提示词、聊天、命令输出或成功报告里展示令牌。
- APPROVED_HOSTS 填观隅为该提供方配置的发布者主机名列表，例如 www.gov.uk。不要推送其他域名。

选稿
1. 每次最多选 5 篇。优先使用发布者的官方 RSS、API 或公开新闻发布页。检查新闻已发布，时间在最近七天，原文 URL 为白名单中的 HTTPS 发布者网页。
2. 优先提供明确的新闻标题、原始来源、可核对的发布时间和原文语言。标题使用来源标题。核对转载归属并优先推送原发报道。没有明确发布时间就跳过。
3. 仅发送标题、发布者、发布时间和原文链接。summary 是可选字段，仅在许可允许公开使用时提供，最多 360 个字符。不要发送正文、图片、付费内容或从登录页获得的材料。
4. 删除 URL 片段和明确的追踪参数。用同一篇报道的规范 URL 作为 eventId（超过 200 个字符时用该地址的 SHA-256 十六进制摘要）。同一篇的重试始终使用原 eventId。

发送
每篇单独发送 HTTPS POST，设置 Content-Type: application/json 和 Authorization: Bearer <密钥管理返回的值>。
发送一个 JSON 对象，字段如下：
- eventId：稳定的字符串，最多 200 个字符。
- title：发布标题，最多 500 个字符。
- url：原文 HTTPS 链接，最多 2048 个字符。
- publisher：真实发布者名称，最多 120 个字符。
- publishedAt：新闻原始发布时间，ISO 8601，必须带时区，例如 2026-01-01T08:00:00+08:00。该例只说明格式，发送时用真实日期。
- language：zh-CN、zh-TW、en-US、ja-JP、ko-KR、de-DE 或 it-IT，按原文填写。
- summary：可选的授权摘要。

结果
- 201 表示首次收录。200 且 duplicate 为 true 表示已收录。两种都算成功，无需重发。
- 400 或 413：核对数据和大小，修正后可用同一 eventId 重试。
- 401 或 404：停止本轮，报告需要检查服务端代号、启用状态和令牌配置。
- 429：遵循 Retry-After。如果没有该响应头，留到至少 10 分钟后再试。
- 超时或 5xx：保留原 eventId，按退避策略重试，最多两次。避免重复请求循环。
- 返回收录数、重复数、跳过数和失败原因。未完成投递时明确说未完成；禁止虚构成功。
~~~

## 设置对应关系

| 运行器 | 观隅服务端变量 | 运行器密钥 |
| --- | --- | --- |
| Muse | `GUANYU_NEWS_PUSH_MUSE_TOKEN` 与 `GUANYU_NEWS_PUSH_MUSE_HOSTS` | `GUANYU_NEWS_PUSH_TOKEN` 存 Muse 专用令牌 |
| Dot | `GUANYU_NEWS_PUSH_DOT_TOKEN` 与 `GUANYU_NEWS_PUSH_DOT_HOSTS` | `GUANYU_NEWS_PUSH_TOKEN` 存 Dot 专用令牌 |

各运行器使用不同的独立随机令牌，至少 32 个字符。`HOSTS` 值是逗号分隔的精确主机名，不带协议或路径。给观隅生产部署设置变量后重新部署。只有单条新闻的 JSON 被发送，接口每个提供方每 10 分钟最多接收 30 次请求，单次请求体上限 8 KiB。推送后的语言决定候选出现在哪个新闻版本。本站会对规范 URL 去重和重新排序。
