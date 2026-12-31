# 0.3.0-iver.6 验证完成后的精确回调

## 证据与判断

- [chemmhi/FishAgent](https://github.com/chemmhi/FishAgent/blob/f69e0976cf035f6e8b1b82b686e7b7521bd7186a/docs/operations/password-login-investigation-20261105.md#L55) 的 LOGIN-IV-004 记录密码登录中人工验证后同轮续接成功，第 22 行说明轮询完成状态。
- [superboyyy/xianyu_spider](https://github.com/superboyyy/xianyu_spider/blob/eb52bd4d1901eee9ba8035e860583cddf50ead4c/tests/test_auth_helpers.py#L69) 的测试将同一路径识别为登录回调。
- [tswawa/xianyu-saas](https://github.com/tswawa/xianyu-saas/blob/a26d0daef054a5e821a4beb7d25b3442fd752898/backend/auth_browser/browser_flow.py#L148) 的浏览器导航逻辑识别同域同路径。

三处均指向 /newlogin/safe/ivCheckLogin.htm。它符合 NEWLOGIN_NESTED_LEAF，旧版会拒绝该路径。这些是第三方证据，未取得官方契约，也不能据此还原实际失败路径。此前匿名页面未声明该接口，本版根据新增证据在代码中固定完整路径，无需页面动态授权。iver.5 的匿名工具仅供研究，不参与登录。

## 独立离线安全审查

审查者指出旧身份检查缺少 ID 时可回退到 Cookie。已对新路径要求签名接口显式返回匹配 ID。复核最终差异未发现阻断项。普通扫码和旧回调保持原行为。

只采用本轮官方轮询完成状态 3 返回的地址。接受 HTTPS 官方绝对地址或根相对地址，原文路径必须精确匹配。拒绝变形路径、片段、控制字符和重复会话参数。回调可以省略 htoken，关联依据为本轮带 htoken 的官方轮询及同一 Cookie 容器。如出现该参数则必须唯一且匹配。保留逐跳同源与会话检查、跳转次数上限、刷新前后身份核对。未增加票据缓存、重放或日志输出。

## 验收边界

仅使用匿名模拟数据。未进行在线登录，无法确认真实回调、身份响应字段或账号恢复。若响应缺少明确身份，新路径会在 IDENTITY_CHECK 停止。无需部署或安排用户再扫码。安装和回滚见 README。

类型检查通过。全量离线测试 25 个文件共 1219 项通过。独立安装 npm 包后，模拟运行 xianyu auth login --verbose 与 auth list。精确路径退出 0、临时目录中模拟账号数为 1，其他目录退出 5、账号数为 0。两种输出均未出现模拟秘密标记。
