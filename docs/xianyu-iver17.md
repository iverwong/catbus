# 0.3.0-iver.17 · 单聊列表中的零参与者

Dot 在 iver.16 观察到 ROW / SECOND_FORMAT / ZERO。[公开客户端实现](https://github.com/zhinianboke/xianyu-auto-reply/blob/2b6f2e88aaf5c1e80e9f003632bfb072cc9a9df4/backend-web/app/api/routes/chat_new.py#L722-L732)把零对端排除在普通会话之外。[另一实现](https://github.com/tswawa/xianyu-saas/blob/a26d0daef054a5e821a4beb7d25b3442fd752898/worker/inbox_sync.py#L29-L71)要求单聊双方均为有效正整数身份且本人在其中。没有官方资料保证零一定代表通知。仅参考协议事实，不使用第三方服务。

## 最小改动与边界

仅对显式 --source newest 的嵌套单聊生效。要求外层成功、已支持的类型、明确可见、有效会话号、第一方通过原身份校验且等于本人、第二方精确为字符串 0 或 0@goofish。商品扩展保持原校验，给出卖家时必须为本人。符合条件只说明该行列出了本人，无法确定对端身份。原位置只输出以下固定对象：

~~~json
{"status":"unidentified","actionable":false,"coverage":"partial"}
~~~

占位项无会话号、对方、商品、时间、正文、红点或未读，不读它的末条消息，不发起历史或回复请求，不推断订单。内部会话号只用于防止同页与可操作行混淆。不能将占位项传给其他命令。调用方先排除 actionable 为 false 或没有有效 id 的条目。正常条目也不代表已获回复授权。

同一服务页每个输出项都带 coverage=partial，保留原顺序、既有隐藏行过滤及普通会话去重。占位项计入 --limit，截断后仍提示部分覆盖。不同服务页独立核对，不能据此声明全量、时间排序或未读完整。红点仍不作为未读数。

不符合上述条件的身份错误、卖家冲突、同号占位冲突、占位与旧式平铺数据混用、平台拒绝等停止该页，不返回该页先前已解析的内容。保留[固定诊断](xianyu-iver16.md)，新增 ROW_CONFLICT。没有新增请求、重试、换路、登录或写入行为。

## 回归与 Dot 核对

按 README 独立安装，沿用 [iver.14 三个离线脚本](xianyu-iver14.md)。合成数据覆盖两种精确零值、截断、正常行前后顺序、同号冲突、非本人、后续异常与服务端拒绝。消息脚本走真实 CLI，以 20 行输入验证前 5 项和续页游标。

仅在平台和环境都允许、当前本人授权仍有效时，Dot 可按原入口进行一次独立核对：

~~~sh
./candidate/node_modules/.bin/catbus xianyu msg list --source newest --limit 5
~~~

仅需单个服务页时去掉 --limit，通用 CLI 在不足指定数量时可能续页。勿使用 --all。仅本地检查占位项字段、正常会话对方和商品。无需分享私信、账号、标识、截图或凭据。失败时仅反馈固定分类，遇到拒绝、身份或权限疑点立即停止。生产仍可保留 iver.16，切回旧入口无需迁移。
