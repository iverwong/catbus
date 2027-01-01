# 0.3.0-iver.11 闲鱼历史查询握手诊断

## 已知事实

Dot 的 iver.10 返回 NETWORK、WS_CONNECT、ready_seen=false、kind=tls、elapsed_ms=4226。会话参数通过本地语法检查，IM 令牌获取已返回，连接器未成功返回套接字。此时尚未发送注册和历史帧，无法验证会话归属、消息权限或历史响应格式。4226 毫秒是整个历史处理器累计耗时。ready_seen=false 在建连失败时符合预期。

旧版仅用错误文本中的 certificate、tls 或 ssl 等词判断 TLS。离线重放发现 CERT_HAS_EXPIRED、UNABLE_TO_VERIFY_LEAF_SIGNATURE 和 HTTP error: 403 Forbidden 均被旧版归为 connect。改动只修正历史查询建连错误的分类。原生库若没有给出具体原因，无法从旧输出还原。本轮没有确认需要改动连接行为的兼容性缺陷。

## 代理与信任边界

- src/core/config.ts 的显式代理优先级为命令行、平台、全局。src/cli/main.ts 和 src/core/http.ts 关闭隐式环境代理发现。HTTP 由 src/core/toolkit.ts 将同一配置交给 createTransport。src/platforms/_shared/impaas.ts 经 src/core/stream.ts 将显式配置传给 websocket。测试拦截在 JS 客户端边界，分别验证无配置和虚构代理值，未建立连接。没有证据说明 JS 层漏传，也没有验证原生层是否支持特定代理方案、CONNECT 和升级请求。
- 核对安装的 [wreq-js 3.2.0](https://www.npmjs.com/package/wreq-js/v/3.2.0) 中 dist/wreq-js.d.ts 的 WebSocketOptions 及 dist/wreq-js.js.map 的 websocket 实现。它将 proxy 交给原生层，支持取决于底层和协议。该选项类型没有独立 CA 参数，不能据此断言它与 Node、系统或其他客户端使用相同根证书。未读取环境证书或配置，没有添加信任、关闭校验或替换客户端。
- HTTP 摘要与 WSS 分属不同目标和传输。[pyxianyu 协议记录](https://github.com/DoLovya/pyxianyu/blob/6d666037df8d007443c0d8a83df0b928b57d9a0b/docs/protocol_ws_im.md) 和本地实现的 WSS 主机一致。HTTP 成功不证明 WebSocket 通道已获准。此前其他主机发生过策略拦截也不能证明这次同因。

## 仅供排查的字段

下例完全合成，不能据此推定真实错误属于 CERT_TRUST。

```json
{"stage":"WS_CONNECT","ready_seen":false,"kind":"tls","reason":"CERT_TRUST","proxy_configured":false,"elapsed_ms":100}
```

proxy_configured 只反映 Catbus 是否收到显式配置，不反映实际路由或透明网关。reason 取自有限错误特征，无法证明错误来自目标还是中间设备。不输出证书、主机、路径、代理值、账号、消息或原始异常。

| reason | 判断与停止条件 |
| --- | --- |
| CERT_TRUST / CERT_VERIFY | 证书链信任或通用验证失败。停止，请环境管理员核对受支持的信任库、证书链和网关策略 |
| CERT_NAME / CERT_EXPIRED / CERT_NOT_YET_VALID | 名称或有效期异常。停止，核对环境时间与证书配置 |
| TLS_NEGOTIATION / TLS_HANDSHAKE / TLS_UNSPECIFIED | 协商、握手告警或信息不足。无法认定访问限制，保持验证开启 |
| PROXY_AUTH_REQUIRED | 收到代理认证要求，停止，交由授权管理员核实 |
| HTTP_REJECTED | 识别到 401、403 或 429 等响应。停止，不据此区分来源，不换通道 |
| TRANSPORT | 结合 kind 判断超时、中止、DNS 或一般传输异常 |

如管理员或平台明确禁止该目标或 WebSocket，立即停止。没有许可或信任异常未解决时不重试。不导出原始异常、代理配置或证书，不重登、不降级。未改登录、存储、历史帧或重试逻辑。

## 离线验收

按 README 独立安装，在解压目录执行以下命令。脚本使用临时合成账号，HTTP 和 WSS 均替换为模拟实现。

```sh
node scripts/xianyu-history-smoke.mjs ./candidate/node_modules/catbus-cli/dist
```

tls 与 blocked 两项均应输出 NETWORK WS_CONNECT，脚本内分别断言 CERT_TRUST 与 HTTP_REJECTED 403，最后显示 list -> history --limit 1 OK。源码专项测试见 tests/xianyu-handshake.test.ts。
