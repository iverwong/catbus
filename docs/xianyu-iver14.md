# 0.3.0-iver.14 · 最近会话错误定位与授权范围

Dot 在 iver.13 证实默认目录可以只有 ID，单会话 recent 已读到 20 条并建立检查点。该页首条是旧消息，无法证明目录按最近活动排序。newest 返回的通用 UPSTREAM 可能来自业务状态、列表、行或游标。[第三方记录](https://github.com/DoLovya/pyxianyu/blob/6d666037df8d007443c0d8a83df0b928b57d9a0b/docs/api_gap_analysis.md#L295-L352)把字段结构标为待验证。未取得实际形状，没有猜测新字段含义或增加接口。

## 变化及停止条件

只改 newest 的异常边界与输入校验。旧版只替换有 detail 的异常，外层 401 等无 detail 的异常可能携带服务端原文。现在统一固定提示，保留错误分类。拒绝显式失败状态和指数形式等非十进制整数游标。既有分页规则保留。无自动重试、切换来源或补查私信。

| error.detail.stage | 含义及处置 |
| --- | --- |
| CONNECT / READY / REPLY | 建连含令牌准备、等待就绪、请求或外层响应失败。停止并查看错误分类，不转发服务端内容 |
| BODY / LIST | 响应体或 userConvs 类型不符。仅核对允许的结构字段 |
| STATUS | 业务失败或状态不受支持。包含限流，停止，不重试 |
| ROW | 单条解析失败，row 只描述出错行结构 |
| MORE / CURSOR | hasMore 不可识别或续页条件不成立，停止翻页 |

body 和 row 仅显示固定字段名、类型、数组长度、首元素结构和未列入字段数量 other_count，深度有限。不会回显任意键、字符串值、服务端说明或数字标识。合成示例节选如下，不能据此推断生产字段。

~~~json
{"stage":"LIST","body":{"type":"object","fields":{"data":{"type":"object","fields":{"userConvs":{"type":"array","length":1,"first":"object"}},"other_count":0}},"other_count":1}}
~~~

## 验收与回滚

按 README 另装。保留现有 iver.13 和 CATBUS_HOME，回滚时使用原入口。以下脚本仅用合成数据和本机回环，TLS 脚本需要 OpenSSL。

~~~sh
D=./candidate/node_modules/catbus-cli/dist
node scripts/xianyu-history-smoke.mjs "$D"
node scripts/xianyu-tls-smoke.mjs "$D"
node scripts/xianyu-trace-smoke.mjs "$D"
~~~

1. 消息脚本覆盖目录、newest 成功及匿名结构、401、限流、recent、历史和模拟回复。另两项核对 TLS 和登录日志。
2. 当前无需线上复试。只有 Dot 确认平台许可、环境授权且未遇明确拒绝时，才可独立执行一次 catbus xianyu msg list --source newest --limit 5。limit 限制展示数量，协议仍请求 20 条。不开调试或原始输出。失败只反馈 error.code 与上述固定结构，禁止传递完整信封、账号、标识、私信、日志或凭据。任何拒绝、验证或策略错误立即停止。
3. 成功则本地比对官方客户端时间、置顶、未读和关联商品。无需写入或发消息。保留[单会话检查点及短时监听](xianyu-iver13.md)，新观察到的消息并不证明平台未读。没有受信结构证据前不再扩展解析。

## 正式渠道

- [闲鱼合作方服务端文档](https://open.goofish.com/doc/development/dev/server.html)要求聚石塔部署与数据存储、淘宝开放平台 OAuth 授权，列出服务商正向订单查询和逆向退款查询。需要先由闲鱼确认合作方资质、应用和接口权限、适用订单范围，再按获批场景部署及授权。个人登录不能证明拥有这些权限。
- [客服系统接入](https://open.goofish.com/doc/development/other/xspace.html)面向小程序客服。未查到可授权普通个人账号读取全部历史私信、未读及跨场景买卖订单的公开流程。保留官方消息页、我买到的、我卖出的、退款售后页作为最终核对渠道。
- [社区隐私政策第四节](https://terms.alicdn.com/legal-agreement/terms/suit_bu1_taobao/suit_bu1_taobao202103021554_43790.html)列出客户端「我的 → 帮助与客服」查阅和复制个人信息的路径。可咨询本人订单副本的范围及格式，未承诺批量导出或提供涉及他人的消息。本人合法整理的订单可用[本地订单工具](xianyu-orders.md)筛选，勿向第三方提供账号或原始记录。其他能力见[能力矩阵](xianyu-iver12.md)及上版验收补充。
