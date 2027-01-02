# 0.3.0-iver.19 · Dot 会话恢复手册

## 对 23:37 结果的判断

旧版 ok=true、logged_in=false 仅说明状态命令正常返回。账号未选中、文件缺失或损坏后回退游客、身份 Cookie 缺失、服务端要求登录，都可能得到同一输出。无法从一次旧结果确定是否过期或是否由环境变化造成。未检查真实文件或账号。不要重放旧票据、反复测试、改时间、切换代理或修改 TLS 信任。

- Catbus 使用 CATBUS_HOME，未指定时主程序默认 ~/.catbus。auth/xianyu/web/_current 是选择器，所选账号的 JSON（通常 default.json）含 schema 1、账号绑定、用户、登录方式、时间和 scopes.main.cookies。登录后不需要另存二维码、临时回调或私信令牌。没有发现第三个登录状态文件。若已有其他当前账号，登录新别名不会自动将它设为当前，必须在本地确认选择。
- device.device_id 由 IM 入口按需生成，状态查询不用它。加密导出清空 device，不移植设备身份。保留 Catbus 自身完整 Cookie 数组及域、路径、顺序、原有效期，过期条目不会因此复活。仅支持当前闲鱼 Web 账号，不读取浏览器、密码管理器或其他平台。额外 scope、非空 tokens 或 extra、未知 schema 会停止。config.toml、代理、系统时钟、根证书、订单与来信检查点均不在会话包里。
- 原版 get 按名称取第一项，实际 HTTP 按域、路径、Unix 秒有效期过滤，同名取首项。新版状态检查同时核对本地身份和目标 URL，拒绝冲突。expires_at 只是某项本地有效期的估计，空值不能证明永久有效。即使文件完整，服务器也可能已轮换、撤销或要求重新验证。
- 扫码后的会话初始化属于登录流程。状态和本人资料调用 loginuser.get，可能收到 Set-Cookie。仅单一令牌错误且拿到变化的非空签名令牌时才允许原流程重签一次，明确会话拒绝、风控和限流停止。已有 msg listen 的定时刷新不能保证长期登录，强制中止可能丢失内存更新。本版不新增后台保活。
- 原先 dispatch 在 finally 落盘，失败响应也可能改变状态。新版 auth status 在副本上操作，要求服务端明确返回同一身份，再复核磁盘是否变更并在输出成功前保存。其余命令仍可能更新本地会话。普通登录分别原子写入凭据和选择器，并非跨文件事务。临时文件独占创建并执行 flush，恢复操作在同一文件系统准备整个 web 目录后 rename。没有跨进程事务锁或断电后目录持久性保证，维护和恢复必须串行，停止并发巡查。异常中止时可能留下私有临时目录，不要将它作为备份。

## 故障现场先离线核对

按 README 另装，不覆盖工作版本。以下工具仅供 Linux，必须显式设置 CATBUS_HOME。应用目录逐级为本人私有目录 0700，文件为本人单链接普通文件 0600。使用可信真实路径，不使用共享目录、软链接或版本库。保留原始备份只读，在私有工作副本上检查。不要把文件、命令完整输出或路径发到聊天。

~~~sh
umask 077
B=./candidate/node_modules/.bin/catbus
S=./candidate/node_modules/.bin/catbus-session
export CATBUS_HOME="$PRIVATE_WORKING_HOME"
"$S" inspect
~~~

inspect 不联网，不输出账号、路径、具体日期或秘密。检查配置指向、授权环境的时钟、原有网络许可和 TLS 配置是否一致，不能据代理是否配置推定网络原因。未通过本地校验时先修复目录或从可信原件恢复，不要覆写原件。

| 字段或原因 | 判断 |
| --- | --- |
| MISSING_DIRECTORY、NO_CURRENT、INVALID_CURRENT、MISSING_ACCOUNT | 数据根、选择器或账号文件未恢复。工具不猜账号 |
| UNSAFE_FILE、PRIVATE_DIRECTORY_REQUIRED、READ_FAILED | 所有者、权限、链接或读取失败 |
| INVALID_JSON、INVALID_CREDENTIAL、INVALID_BINDING、UNSUPPORTED_SCHEMA、UNSUPPORTED_STATE | 文件、平台或版本绑定异常，停止 |
| local.identity、session、signature | 分别表示身份、会话辅助项和签名项的本地状态。PRESENT、MISSING、EMPTY、EXPIRED、OUT_OF_SCOPE、CONFLICT；辅助项或签名项缺失本身不能判定远端过期 |
| expired_entries、online_verified | 本地过期项数量；离线工具永远不会确认线上有效 |
| AUTHENTICATION_FAILED、INVALID_ARCHIVE | 密钥或文件不匹配、损坏等。不要覆盖或跳过校验 |
| TARGET_EXISTS | 换新版本文件名或全新恢复目录 |

## 正常登录成功后保留版本

只在本人已授权且已验证的 Catbus 环境操作。检查当前账号无误，暂停其他调用。指定已有私有目录和从未使用的新文件名。密钥必须是独立安全存储提供的 32 字节二进制随机密钥，不能用口令、文本、换行或可预测内容。可在获准的独立密钥环境用 openssl rand 32 生成，直接写入受保护的新文件，禁用命令回显。不要通过聊天、命令参数、环境变量值或共享文件传递密钥。下列 KEY_FILE 仅指私有文件路径。密钥与密文分开保管，二者都需能在云环境重建后安全取回，丢失密钥无法恢复。

~~~sh
"$S" export "$NEW_ARCHIVE" < "$KEY_FILE"
"$S" verify "$NEW_ARCHIVE" < "$KEY_FILE"
~~~

每条命令检查退出码，失败即停。版本 1 使用 AES-256-GCM、随机 96 位 nonce、认证头和 128 位认证标签。导出只新建文件，不自动替换已验证备份。verify 仅验证完整性和本地结构。由 Dot 在批准的私有存储保留多代密文并记录验证状态，不能上传 GitHub、Library 或共享盘。成功刷新后旧备份可能失效，应在确认新状态后另建新版本。不使用自动导出，避免保存未经确认或过期的状态。

## 重建、验证和回滚

校验发行包 SHA256 和内部 SHA256SUMS，独立安装。仅由 Dot 在本人授权环境内执行。恢复目录必须全新，工具拒绝已有 auth/xianyu/web。保留原工作目录及备份，勿在原件上尝试修复。

~~~sh
export CATBUS_HOME="$NEW_PRIVATE_HOME"
"$S" verify "$ARCHIVE" < "$KEY_FILE"
"$S" import "$ARCHIVE" < "$KEY_FILE"
"$S" inspect
~~~

离线检查通过且原环境许可、身份和网络均确认后，按需只做一次在线检查，不使用 verbose、raw 或转发日志。

~~~sh
"$B" xianyu auth status --diagnose
~~~

- 只有 ok=true、data.logged_in=true、data.diagnosis.reason=VERIFIED 才表示此次通过。local 是本次请求前的状态，resigned 表示发生过正常令牌重签，proxy_configured 只表示配置存在。诊断模式隐藏用户及账号别名。
- NO_SELECTION、LOCAL_UNREADABLE、LOCAL_IDENTITY 先回到离线检查。IDENTITY_UNCONFIRMED 表示响应缺乏明确身份或发生冲突，立即停用。SESSION_REJECTED 表示平台要求登录，停止巡查，需本人走正常官方登录。不能通过导入来延长失效会话。
- NETWORK、RISK_CONTROL、UPSTREAM 或 STATUS 表示请求未通过，不能判定已登出。策略或验证拒绝立即停止。SAVE 表示磁盘变更或写入未确认，先排除并发及权限问题。只分享上述固定状态字段，不分享原始日志。
- 成功后再切换入口，旧版 iver.18 可继续使用原目录。回滚不保证旧登录仍有效。确认登出或撤销后不要再使用旧备份。交易与消息能力见 [iver.18](xianyu-iver18.md)。

## 无账号回归

~~~sh
D=./candidate/node_modules/catbus-cli/dist
node scripts/xianyu-session-smoke.mjs "$D"
node scripts/xianyu-trace-smoke.mjs "$D"
node scripts/xianyu-history-smoke.mjs "$D"
node scripts/xianyu-tls-smoke.mjs "$D"
~~~

可仅对第一条脚本传 CATBUS_TEST_PREVIOUS_DIST 指向可信 iver.18 安装包的 dist，以旧版生成合成登录，再从新版完成备份和重建。脚本只在隔离临时目录操作，身份接口全程模拟。TLS 脚本需要本机回环和 OpenSSL。
