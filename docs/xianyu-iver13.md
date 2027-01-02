# 0.3.0-iver.13 · 识别近期活动和单会话增量

Dot 在 iver.12 证实账号、在售商品和 WSS 历史读取成功。默认目录三条只有 ID，第一条历史为空，第二条出现 2025-06-07 的消息。这不足以确定最近会话或未读。登录、TLS、存储、发送逻辑不变。其他能力沿用[上版矩阵和三项离线验收](xianyu-iver12.md)，其中 TLS 和历史以上述实测为准。

[公开网页流程记录](https://github.com/DoLovya/pyxianyu/blob/6d666037df8d007443c0d8a83df0b928b57d9a0b/docs/mtop_taobao_idlemessage_pc_session_sync.md#L184-L194)说明目录与详情分开，置顶会影响顺序。[最近会话协议记录](https://github.com/DoLovya/pyxianyu/blob/6d666037df8d007443c0d8a83df0b928b57d9a0b/docs/api_gap_analysis.md#L295-L352)明确标为待验证。未找到保证完整时间排序、全部置顶覆盖及个人订单同步权限的官方说明。第三方实现不能证明授权。

## Dot 可选只读核对

按 README 独立安装。以下为相互独立的检查，仅限平台和环境均授权时由 Dot 选用。默认目录保留服务顺序。不要循环、批量取历史或用其他入口重试拒绝。遇到权限、策略、证书、验证或限流错误立即停止。线上输出含私信，只在受保护终端查看，禁用调试、录屏和日志转发。

~~~sh
B=./candidate/node_modules/.bin/catbus
"$B" xianyu msg list --source newest
"$B" xianyu msg list --seconds 15
"$B" xianyu msg recent "$CID"
"$B" xianyu msg recent "$CID" --since-id "$CHECKPOINT"
~~~

- newest 是已有实验性 WS 页。对照官方客户端确认同一会话的时间、摘要、未读和商品。仅比较实际有时间的记录，缺字段保持 null，不能推断全局最新。未读数只接受明确返回的计数。
- 短时监听只覆盖连接期间收到的推送，可能包含重放。按会话保留较新来信，按时间降序，未知时间放最后。同时间不能判定先后。无推送不能证明没有未读。message_id、message_type、direction、item_id 供本地核对，未发已读命令，平台端副作用未验证。
- CID 取自官方已确认目标或对应会话 id。recent 每次只查该会话首屏一次。baseline 只建立基线，checkpoint 作为不透明字符串仅在同账号同会话使用，工具不落盘。下次有自然活动再核对。matched 时 incoming_since 由旧到新，仅为本页检查点之前排列的来信，不代表平台未读或完整变更。outgoing_since 和 unknown_since 分列，未知方向需人工确认。完成核对后再更新检查点。
- empty 仅指首屏为空。gap 表示未找到原 ID，ambiguous 包括顺序、时间、重复 ID 等异常。均不推进检查点，不自动翻页，使用官方客户端核对。错会话或非数组响应报错。latest 只代表可信首屏头部，peer 只取该条明确外部发送者，可能是系统通知，不能认定为买家。text、image、明确的 card 与 other 分开。item_id 仅取消息明确的商品扩展，绝不解析正文猜测，不从旧消息继承。没有自动回复。
- [订单工具](xianyu-orders.md)新增本地精确查询。运行 ./candidate/node_modules/.bin/catbus-orders list examples/xianyu-orders.tsv --item 102 --direction sell 应只返回一条待发货、金额未知。可按商品核对本人整理的买入或卖出记录，一个商品可能对应多笔订单。实时订单、售后、未读权威状态请使用官方客户端。无真实交易写入。

回滚只需继续使用原 iver.12 路径，账户和历史文件无需迁移。
