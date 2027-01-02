# 0.3.0-iver.15 · newest 嵌套单聊兼容候选

Dot 在 iver.14 观察到 userConvs 数组长度 20、hasMore 和 nextCursor 都为数字，首行和失败行各有两个未知字段。该结构与公开的 type 和 singleChatUserConversation 两键模型相容，尚未证实生产返回的是这两个键。此版只扩展显式 newest 入口。此前的默认目录、历史、检查点、登录、TLS、凭据和回复逻辑均保留。

## 独立实现依据

- [goofish-client 类型声明](https://github.com/11273/goofish-client/blob/30b153653588d4d4e1d9038290b1e968525e5be4/src/types/im/conversation.ts#L187-L268)列出单聊、成员、红点、末条消息和分页的嵌套结构。[消息模型](https://github.com/11273/goofish-client/blob/30b153653588d4d4e1d9038290b1e968525e5be4/src/types/im/conversation.ts#L80-L155)将消息 unreadCount 放在另一层。
- [xianyu-saas](https://github.com/tswawa/xianyu-saas/blob/a26d0daef054a5e821a4beb7d25b3442fd752898/worker/inbox_sync.py#L57-L90)区分 type 1，核对参与者、会话、商品及末条消息状态。
- [xianyu-auto-reply-golang](https://github.com/liu-jincheng/xianyu-auto-reply-golang/blob/33c3d191428e1ccee797cf8b83004a333b3d5e72/internal/api/chat_im_history.go#L28-L75)独立使用同一嵌套路径。该实现将 redPoint 当作未读，但第一份资料只称红点。缺乏平台语义确认。
- 前两份仓库 LICENSE 为 GPLv3，第三份为 AGPLv3。仅核对协议事实，未复制代码、真实样本或引入依赖。以上不能替代[平台授权](xianyu-iver14.md)。

## 读取边界

1. 只解析明确的 type 1 单聊。会话 ID 只取 singleChatUserConversation.singleChatConversation.cid。pairFirst 和 pairSecond 必须不同且其中一方是本人。另一方不是当然的买家。若有商品卖家标识也必须属于双方。显式不可见行不展示。未知类型、缺少可靠 ID 或身份冲突会停止该页并给出 ROW，不能据此自动回复。
2. item_id 来自单聊 extension.itemId。last_message 和 updated_at 只从状态、会话及已有发送者与商品引用一致的 lastMessage.message 提取。时间使用 13 位 createAt 毫秒，输出 UTC。缺失或冲突时保留空值。不使用置顶、修改时间、会话号推断新旧。保持服务端顺序。
3. 嵌套单聊只在明确非负整数时展示 red_point。unread 仍为 null，即使红点为 0 或末条消息附带 unreadCount。平铺格式原有的会话 unreadCount 映射不变。
4. 错误诊断增加固定单聊键的类型，未知键只计数。禁止共享正常结果、账号、原始响应、标识、日志和私信。无自动补查、重试、换路或标记已读操作。

## 验收

按 README 独立安装，按 [iver.14 清单](xianyu-iver14.md)运行三个离线脚本。消息脚本使用合成的 20 行两键响应，检查真实 CLI 展示 5 条、分页、商品、摘要、红点和未读分离，以及错误账号仅返回结构诊断。单测另覆盖反向成员、超长字符串 ID、不安全数值、重复及隐藏行、消息冲突、未知键和拒绝。

如平台与环境均允许，由 Dot 在独立入口只核对一次：

~~~sh
./candidate/node_modules/.bin/catbus xianyu msg list --source newest --limit 5
~~~

在本地与官方客户端核对对方、商品、末条时间、摘要和置顶。红点与未读分别对照，不以单次一致推定语义。失败只反馈 error.code 和 error.detail。遇到拒绝、限流、证书异常或新结构即停，不切换入口重试。保持 iver.14 可回滚。完整顺序、未读和订单继续以官方客户端为准。
