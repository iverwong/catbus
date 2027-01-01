# 闲鱼私信历史查询诊断 · 0.3.0-iver.10

## 结论

Dot 反馈 iver.9 登录、本人身份和默认会话摘要已通过，历史查询返回 NETWORK。默认列表走网页 HTTP 摘要，历史查询还需单独的 IM 令牌、WebSocket 握手、注册同步与历史应答。原错误码无法区分这些环节，不能推断账号失效、网络策略拒绝或服务器故障。此次只用本地源码、合成 HTTP 与模拟套接字，未实际连通平台。

会话参数取列表 data 中目标条目的 id，不能用 peer.id、商品号、消息号或分页游标。保留数字字符串，允许单个 @goofish 后缀，发送时只加一次。不要把长数字转换成 JS Number。摘要允许更宽的 ID 格式，历史只支持数字格式，其他格式会在联网前报 USAGE。数字格式正确也不能证明会话归属或可读权限。

核对本地公开源码快照 [pyxianyu 会话摘要](https://github.com/DoLovya/pyxianyu/blob/6d666037df8d007443c0d8a83df0b928b57d9a0b/docs/mtop_taobao_idlemessage_pc_session_sync.md)、[历史查询实现](https://github.com/DoLovya/pyxianyu/blob/6d666037df8d007443c0d8a83df0b928b57d9a0b/src/pyxianyu/xianyu_live.py#L109) 和 [协议记录](https://github.com/DoLovya/pyxianyu/blob/6d666037df8d007443c0d8a83df0b928b57d9a0b/docs/protocol_ws_im.md)。历史请求使用 listUserMessages、数字起始游标 9007199254740991、每页 20 条，按 mid 配对应答。--limit 1 只限制返回给调用者的条数，服务端仍可能返回整页。参考实现等待 /s/vulcan，Catbus 既有逻辑最多等 10 秒后继续。未改变等待策略、帧格式、目标、代理、登录或凭据存储。

## 已改动

共享 IMPaaS 请求原先在发送完成后才开始等待应答和超时，发送悬挂时可能无法按时退出，断线时还可能留下未处理的拒绝。现在发送与应答共同受原有请求时限约束，结束清理挂起请求。该修正亦涉及淘宝等共享调用者，不给握手、注册或整个命令新增总时限。未增加重连或回退逻辑。历史消息明确携带其他会话编号时拒绝输出，未提供编号时沿用请求编号。以上缺陷均无法据此认定为本次真实失败原因。

## 读错误字段

只看 error.code 与 error.detail。示例为合成的握手阶段错误。

```json
{"code":"NETWORK","detail":{"stage":"WS_CONNECT","ready_seen":false,"kind":"transport","elapsed_ms":160}}
```

| stage | 能判断的范围 |
| --- | --- |
| INPUT | 参数或游标无效 |
| TOKEN | 获取 IM 令牌，尚未建立 WebSocket |
| WS_CONNECT | 建立连接或握手失败 |
| WS_REGISTER / WS_SYNC | 注册帧或同步帧发送失败 |
| REGISTER_REJECTED | 收到关联注册编号的拒绝，401 仍保留 AUTH_EXPIRED |
| WS_READY | 等待就绪时出现错误或断线 |
| HISTORY_SEND | 发送历史查询未完成 |
| HISTORY_REPLY | 等待或处理历史响应，可能超时、断线或被拒 |
| DECODE | 消息转换或会话编号核对失败 |

ready_seen 指出出错前是否曾收到就绪推送，不证明注册成功。kind 仅保留有限分类，connect 也可能是连接已关闭，transport 表示缺少更细信息。protocol_code 仅为识别出的协议码，不代表 HTTP 握手状态。elapsed_ms 为本次处理累计耗时。错误详情不带原始异常、会话编号、消息和令牌。不要分享完整命令行、成功输出、原始响应、日志或凭据。遇到明确拒绝、网络限制或风控即停，不切换通道。不需要重新扫码。

## 独立复验

按 README 安装后，在解压目录运行以下脚本。它在临时目录建立合成账号，替换 HTTP 和 WebSocket 发送器，加载安装包 CLI 入口。不要换成生产目录或真实数据。

```sh
node scripts/xianyu-history-smoke.mjs ./candidate/node_modules/catbus-cli/dist
```

依次模拟连接失败、历史响应拒绝、提前断线、令牌请求超时、响应会话冲突，并检查超长会话 ID 从摘要到历史查询完整传递。最终应显示 list -> history --limit 1 OK。源码 tests/xianyu.test.ts 另测发送挂起、等待超时、注册拒绝和分页。旧固定时钟样例可能产生相同注册与请求 mid，冲突时优先判注册拒绝，独立脚本按实际请求 mid 回应。
