# 0.3.0-iver.9 扫码登录脱敏日志

当前云环境已有明确的网络策略拦截。本轮不执行线上登录，不修改网络、代理、校验、重试或凭据保存逻辑。此功能不能解除拦截。

## 使用边界

诊断默认关闭，仅对闲鱼二维码登录有效。以后在平台和运行环境均明确允许的正常扫码流程中，可为该进程设置 CATBUS_XIANYU_TRACE_FILE，值为私有目录内尚不存在的绝对文件路径。每轮换新文件。启动诊断后同步逐行写 JSONL，Linux 权限 0600。不覆盖已有文件，创建或写入失败时在终端提示 XIANYU_TRACE_UNAVAILABLE，原登录继续。不要用凭据、缓存或共享目录作输出位置。只保留必要时间，诊断后删除。

只有独立 JSONL 文件属于脱敏日志。终端仍按原流程显示二维码与登录结果，切勿保存或共享 stdout、stderr、终端录像、缓存或账号文件。没有将二维码、扫码内容、请求或响应数据、原始路径、参数、账号标识、异常消息或堆栈写入诊断文件。

## 读法

- seq 为本轮序号，at 是 UTC 时间，elapsed_ms 是单调计时累计毫秒，duration_ms 是阶段或请求耗时。每个 STAGE_START 对应 STAGE_END。REQUEST_START 在客户端发起请求前写出，REQUEST_END 记录客户端返回的 HTTP 状态或异常分类。仅覆盖应用层请求，不分析传输层内部跳转。
- INIT、FORM、QR_CREATE、QR_DISPLAY、QR_POLL、TOKEN_LOGIN 记录初始化、表单、生成、展示、轮询及登录分支。仅当上游明确返回扫描或确认状态时才有 SCANNED、CONFIRMED，不能据缺失推断未扫码。
- VERIFY_ENTRY、可选 VERIFY_MODES、VERIFY_DISPLAY、VERIFY_POLL 记录官方验证。VERIFY_PASSED 表示收到完成状态，之后仍需回调验证、请求及会话检查。
- SESSION_REFRESH 刷新会话，IDENTITY_CHECK 核对身份，SAVE 涵盖凭据写入及当前账号设置。只有 END 且 result 为 OK 表示登录处理成功。SAVE_FAILED 表示保存阶段未全部完成，不能据此断言磁盘上没有任何文件。
- HTTP_ERROR 与状态码说明收到 HTTP 错误响应。NETWORK_TIMEOUT、NETWORK_DNS、NETWORK_TLS、NETWORK_PROXY、NETWORK_ABORT、NETWORK_CONNECT 继承客户端分类，http 为 null 表示没有可记录的响应。HTTP 200 仍需检查后续业务阶段。
- 缺 END 时查看最后完整行及之前最后一个成功阶段。若尾行不完整，忽略该行。仅见 REQUEST_START 可能是进程终止、仍在等待或记录中断，无法单凭此认定策略拦截，也不能推断服务器已收到请求。请结合独立的云平台策略提示、进程退出信号和时间核对。文件在同一文件系统内保留，工作区重建或掉电不保证留存。

## 合成中断样例（节选）

```jsonl
{"seq":45,"at":"2027-01-01T12:00:04.120Z","elapsed_ms":4120,"stage":"CALLBACK_SESSION","event":"STAGE_END","duration_ms":1,"result":"OK"}
{"seq":46,"at":"2027-01-01T12:00:04.120Z","elapsed_ms":4120,"stage":"SESSION_REFRESH","event":"STAGE_START"}
{"seq":47,"at":"2027-01-01T12:00:04.121Z","elapsed_ms":4121,"stage":"SESSION_REFRESH","event":"REQUEST_START","host":"h5api.m.goofish.com","path_class":"SESSION_REFRESH"}
```

## 离线复验

在交付包解压目录按 README 安装后执行以下命令。脚本在独立临时目录替换 HTTP 发送器，仅终止自身创建的模拟子进程，不使用原有账号。

```sh
node scripts/xianyu-trace-smoke.mjs ./candidate/node_modules/catbus-cli/dist
```

依次检查成功、SIGKILL 中断、模拟网络超时及保存失败。预期每项输出 OK。源码另有 tests/xianyu-login-diagnostics.test.ts 覆盖 HTTP 403、脱敏、顺序和权限。
