# 闲鱼扫码登录诊断 · 0.3.0-iver.3 候选版

基线为维护分支 70aff7b。候选包供 Dot 云电脑独立安装验收，未部署。旧版统一过滤异常时丢弃了失败阶段。看到 XIANYU_HUMAN_VERIFICATION_QR_READY 只说明已展示第二张二维码。手机端确认通过、客户端收到完成状态、官方回调完成、登录态保存是不同的步骤，旧日志无法反推出失败原因。

## 读取结果

仅在下一次用户主动发起并获准的登录中使用。正常运行 catbus xianyu auth login，不需要 verbose。失败时只取标准输出 JSON 的 error.code、error.detail.stage、error.detail.reason 和退出码。不要转发整份输出或 stderr，后者仍有供本人扫码的二维码。不要收集网络响应、地址、缓存、凭证或账号标识。遇到拒绝或风控立即停止，不自动重试。

| stage | 如何理解 |
|---|---|
| INIT / FORM / QR_CREATE / QR_DISPLAY / QR_POLL | 初始化、读取表单、生成与展示首个二维码、等待确认 |
| TOKEN_LOGIN | 普通确认后的登录请求 |
| VERIFY_ENTRY / VERIFY_MODES / VERIFY_DISPLAY | 读取官方验证页、选择页、展示第二张二维码 |
| VERIFY_POLL | 查询第二次验证状态。STATUS_INVALID_JSON、STATUS_MISSING、STATUS_UNRECOGNIZED 分别表示响应无法解析、缺字段或状态不在已支持范围。不能据此推断用户未通过验证 |
| CALLBACK_VALIDATE | 完成状态后的地址检查。CALLBACK_MISSING、INVALID_URL、ORIGIN_BLOCKED、PATH_BLOCKED、SESSION_CHANGED 分别表示缺地址、格式无效、来源不符、路径不符或验证会话不符 |
| CALLBACK_REQUEST | 访问回调或处理跳转。拒绝、跳转异常及不同会话均停止 |
| CALLBACK_SESSION | SESSION_MISSING 表示回调结束后缺少必要的登录标识 |
| SESSION_REFRESH | 刷新后检查 HTTP 状态及账号一致性。SESSION_CHANGED 表示账号标识发生变化 |
| IDENTITY_CHECK | 核验当前用户。IDENTITY_MISMATCH 表示不一致，CHALLENGE_REQUIRED 或 RATE_LIMITED 表示接口要求额外验证或限流 |
| SAVE | 登录凭证的本地保存或账号冲突检查 |

通用原因 REQUEST_FAILED、HTTP_REJECTED、BODY_READ_FAILED、BODY_TOO_LARGE、REDIRECT_MISSING、REDIRECT_LIMIT 和 POLL_TIMEOUT 分别指请求失败、非成功 HTTP 响应、正文读取失败、响应过大、缺跳转目标、跳转超限和轮询超时。FAILED 仅表示该阶段发生其他错误，结合 error.code 判断类别。登录成功输出不变。

## 安全与兼容

回调来源和路径白名单未扩大。修复同源回调本身无会话参数、后续重定向却引入另一会话标识的漏检。现在整条跳转链与已知验证会话核对。登录刷新拒绝或账号变化也会停止。未增加自动重试、模拟通过或其他验证方式。以上修复不证明它们曾触发线上故障。

安装、版本回退和源码恢复见随包 README。上一版为 0.3.0-iver.2。切换程序不要覆盖 CATBUS_HOME，不要同时启动多个登录。仅使用模拟响应验证，尚未进行真实登录验收。
