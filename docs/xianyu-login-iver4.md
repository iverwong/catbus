# 0.3.0-iver.4 候选版 · 回调路径分类

本次只改诊断。基于 11c05bc，保持登录流程、请求次数、HTTPS 来源、验证会话检查、回调正则、退出码以及失败不保存登录态的行为。未部署。前一版说明见 [iver.3](xianyu-login-iver3.md)。

## 已确认的事实与证据边界

iver.3 返回 CALLBACK_VALIDATE / PATH_BLOCKED 表示轮询进入完成分支，回调地址能解析、来源检查通过，且没有检测到与已知验证会话冲突的标识。路径检查拒绝了该地址，客户端没有访问它。检查允许回调省略会话参数，所以不能据此断言回调携带了绑定证明。

历史 v2 补丁只要求同源路径包含 ivCheckLogin。该条件比现有规则宽，历史成功不能证明具体前缀、后缀或目录结构。现有上游、两份参考项目及公开资料中未找到能证明新增合法路径的官方依据。[闲鱼合作方文档](https://open.goofish.com/doc/development/dev/server.html) 描述的是小程序授权，不适用于这里的网页二次验证。没有恢复旧的子串放行规则。

## 使用与隐私

不要为诊断重复发起真实登录。仅在后续用户主动授权的登录中，若再出现 CALLBACK_VALIDATE / PATH_BLOCKED，只需报告 error.detail.path_class 这一枚举。无需打开调试模式，不要转发整段 stdout、stderr、二维码、缓存、响应或 URL。遇到拒绝立即停止。其他错误沿用原有诊断。

分类只读取已解析 URL 的 pathname，在路径已被拒绝后执行。不会输出路径片段、查询参数、片段标识、长度、哈希或服务端文本。一次只返回一个固定类别，按下表从上到下优先匹配。分类仅供排查，任何枚举均不证明地址合法，也不会触发请求。

| path_class | 说明 |
|---|---|
| ENCODED | 路径含百分号，未尝试解码 |
| REPEATED_SEPARATOR | 路径含连续分隔符 |
| TRAILING_SLASH | 标准末段后有尾斜线 |
| IV_MINI_LEAF | 标准末段位于 iv 下的 mini 目录或其子目录 |
| IV_NESTED_LEAF | 标准末段位于 iv 的其他子目录 |
| NEWLOGIN_NESTED_LEAF | 标准末段位于 newlogin 子目录 |
| OTHER_PREFIX_LEAF | 标准末段位于其他目录结构 |
| CASE_VARIANT | 末段大小写不同 |
| SUFFIX_VARIANT | 末段带不同扩展名 |
| EMBEDDED_NAME | 名称仅作为路径中的子串出现 |
| OTHER | 其余形式 |

标准末段指 ivCheckLogin，允许已有的 .htm、.do 或无扩展名。测试中的非白名单路径全部为合成输入，没有采集真实回调。后续只有在可信官方证据支持精确路径时才考虑单独变更白名单。
