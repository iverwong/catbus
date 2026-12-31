# 0.3.0-iver.5 公开回调声明检查

本版只供离线复核和匿名检查。无需切换生产、读取账号或扫码。登录逻辑与 iver.4 相同，遇到相同响应仍会拒绝。

## 已核实的边界

Dot 的 NEWLOGIN_NESTED_LEAF 表示解析后路径位于 newlogin 下，含额外目录并且末段符合原规则。无法据此确定中间目录、后缀或是否明确携带匹配的会话标识。没有检测到冲突也可能是响应缺少标识。

本次匿名检查 [官方登录页](https://passport.goofish.com/mini_login.htm?lang=zh_cn&appName=xianyu&appEntrance=web&styleType=vertical&notLoadSsoView=false&notKeepLogin=false&isMobile=false&qrCodeFirst=false&stie=77) 及其 [登录脚本](https://x.alicdn.com/vip/havana-nlogin/0.10.39/index.js)，二者均未发现 ivCheckLogin 字面量。window.viewConfig.api 中的 getQRCodeApi 和 checkQRCodeApi 指向 /newlogin/qrcode/generate.do 与 /newlogin/qrcode/query.do。它们只证明生成与查询接口，无法证明验证回调也在该目录。匿名页面可能与具体验证页面不同。

## 无需扫码的复核

按 README 独立安装后执行一次以下命令。只请求固定公开页面，不跟随跳转、不生成二维码、不读取 Catbus 凭证、不执行页面脚本、不输出页面内容。

```sh
node ./candidate/node_modules/catbus-cli/dist/platforms/xianyu/web/audit-callback.js
```

- NO_API_DECLARATION 表示该配置的顶层接口表未发现明确名称。停止，等待官方资料更新。
- QR_TEMPLATE_REVIEW 表示发现符合预设候选格式的声明。该格式仅用于筛查，来源是模拟样例。MANUAL_REVIEW 表示其他相关线索。两者都需要维护者复核公开源码。
- CONFIG_UNRECOGNIZED、PAGE_UNAVAILABLE 或 CHECK_INCONCLUSIVE 表示格式、响应或读取失败。停止，不重试验证。

检查仅匹配单个 JSON 配置片段，不能判定脚本是否执行、字段语义或排除页面反射。其结果不参与授权。后续须从官方静态代码或文档确认回调字段语义及精确路径，再将固定值纳入审查。新增路径应同时要求本次扫码前可信配置声明相同字面值、官方完成状态、严格同源、未归一化路径精确匹配及唯一且匹配的会话标识。缺失或冲突均拒绝。不得依据相邻接口拼接地址、探测候选路径或保留真实回调。

## 候选验收

Node 24.22.3 类型检查通过，25 个测试文件共 1199 项通过。离线安装 npm 包后用模拟响应运行 xianyu auth login --verbose，返回 5、PATH_BLOCKED、NEWLOGIN_NESTED_LEAF，auth list 为空，输出未包含模拟秘密。云环境默认网络下匿名检查为 CHECK_INCONCLUSIVE，启用系统 CA 与环境代理后得到 NO_API_DECLARATION。未验证真实账号。
