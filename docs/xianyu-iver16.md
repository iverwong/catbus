# 0.3.0-iver.16 · newest 单聊校验诊断

## 能确认的范围

Dot 的 iver.15 结果已确认两键单聊结构。旧版进入 ROW 后，已知该行 chat 存在且无平铺 ID 混入。旧版 visible 不为 1 时会跳过该行，缺少 lastMessage 时仍能构造空摘要。这两项不能解释该行抛错。type 为数字不保证其值受支持，字符串也不能证明是合法数字 ID。旧诊断没有展开 extension 的子字段。仅凭那份结构无法区分类型、ID、双方关系、本人归属和卖家校验失败。没有证据要求修改单聊类型或放宽成员校验。

[公开字段及对照实现](xianyu-iver15.md)和[参与者示例](https://github.com/11273/goofish-client/blob/30b153653588d4d4e1d9038290b1e968525e5be4/docs/examples/im.md#L133-L141)支持数字和精确的 @goofish 后缀。[另一个实现](https://github.com/zhinianboke/xianyu-auto-reply/blob/2b6f2e88aaf5c1e80e9f003632bfb072cc9a9df4/backend-web/app/api/routes/chat_new.py#L722-L745)提到空或零参与者可能是通知，还处理 JSON 字符串形式的扩展。仅核对协议事实。零值仍终止，不推断系统身份，不接受任意域。旧版对字符串扩展漏检卖家，新版仅接受最多 65536 个代码单元的单层 JSON 对象或原本的对象，并执行相同校验。此修复不解释本次对象型扩展。

## 固定诊断

仅返回第一条失败规则。错误阶段仍是 ROW，不回显原始值、扩展内容、任意键或异常文本。id_class 只在格式错误时出现。

| reason | 含义 |
| --- | --- |
| TYPE_UNSUPPORTED / CHAT_STRUCTURE / MIXED_ENVELOPE | 非已支持单聊类型、结构异常或混用平铺字段 |
| VISIBILITY_UNKNOWN | 未知显式可见状态。0 仍隐藏，1 可继续，字段缺失沿用原行为 |
| CID_FORMAT / FIRST_FORMAT / SECOND_FORMAT | 会话或参与者标识格式不支持 |
| PAIR_DUPLICATE / SELF_FORMAT / SELF_NOT_MEMBER | 双方重复、本地身份格式异常或双方不含本人 |
| EXTENSION_INVALID / SELLER_FORMAT / SELLER_CONFLICT | 商品扩展无效、卖家格式不符或卖家不属于双方 |
| ROW_OTHER | 其他行错误，不能据此认定身份 |

id_class 仅有 MISSING、ZERO、LEADING_ZERO、OTHER_SUFFIX、NON_DECIMAL、NON_SCALAR、NON_POSITIVE、UNSAFE_NUMBER。它描述校验失败的类别，不提供实际后缀或标识。未增加接口、重试、自动回复或另一种身份推断方式。

## 回归与交接

按 README 独立安装并按 [iver.14](xianyu-iver14.md) 运行三项离线检查。消息脚本构造同样的 20 行响应，验证相同字段类型与未知键数量可对应不同失败原因。另测字符串扩展冲突、非法 JSON 和正常单聊。维护旧入口，回滚只需使用原路径。

仅在平台与环境均授权且确认本人会话有效时，Dot 可独立执行一次：

~~~sh
./candidate/node_modules/.bin/catbus xianyu msg list --source newest --limit 5
~~~

只反馈 error.code、detail.stage、detail.reason 和可选 detail.id_class。无需传递整个信封或原始数据。不确定身份、权限、证书、拒绝或限流时停止，不跳过失败行，不切换通道重试。成功时仅本地核对官方客户端，仍不把红点视为未读。
