# Catbus 闲鱼维护版 0.3.0-iver.6 候选版

详见 [官方验证后回调兼容性与安全审查](xianyu-login-iver6.md)。仅供审查，未部署，无需为此重新扫码。
基于 cv-cat/catbus 的 v0.3.0（87dfce4），维护分支 iver/0.3.0。沿用 MIT 许可、原命令入口、凭证格式、账号隔离及签名客户端。没有新增运行时依赖。参考 DoLovya/pyxianyu 6d66603（MIT）和 EarthChen/xianyu-sdk-ts abbc1ce（package.json 声明 MIT，未见独立许可证），只核对接口，没有引入其源码或运行时。

## 安装与回滚

使用 Node 24.15+ 的 24.x 版本。在解压交付包的目录执行以下命令，独立安装，不覆盖现有 Catbus。

```sh
sha256sum -c SHA256SUMS
npm install --prefix ./candidate --ignore-scripts ./catbus-cli-0.3.0-iver.6.tgz
B=./candidate/node_modules/.bin/catbus
"$B" --version
CATBUS_HOME="$(mktemp -d)" "$B" xianyu auth status
```

Dot 在原生产环境直接指定候选可执行文件，以原服务账号和原 CATBUS_HOME 串行执行下列只读验收。避免与旧进程同时刷新凭证，不复制登录数据。遇到拒绝、风控或身份验证立即停止。核对账号和结果后再切换调用路径，回滚只需改回原路径。不要在本版本上叠加旧 JS 补丁。

```sh
"$B" xianyu auth status
"$B" xianyu user get me
"$B" xianyu item search 键盘 --limit 5 --sort price_asc
"$B" xianyu item search 键盘 --cursor 2 --sort price_asc --limit 5
"$B" xianyu item list --limit 20
"$B" xianyu msg list
```

- 搜索支持 general、latest、price_asc、price_desc，页码从 1 开始，每次请求 20 条。Dot 在 0.3.0-iver.1 只读验证了价格升序的前两批各 5 条，页内续读无重复，尚未验证搜索跨页。我的商品只查本人主页，可能缺少下架商品，Dot 已核对 20+3 条跨页无重复，分页暂按页码，服务端要求分组或 nextPageModel 时可能重复或遗漏。先核对两页再使用自动翻页。
- msg list 默认走网页消息中心 session.sync 3.0，读取已有会话摘要，按会话 ID 在页内去重。先将第一页的 ID、时间、未读数与官方列表核对。若 page.has_more 为真，传 --cursor 加原样的 page.cursor 取下一页。游标包含会话标识，不要分享。只反馈匹配与否及数量。只读验收无需登录或写操作。
- msg list --source newest 为可选的 WebSocket 实验查询，首个游标取最大安全整数，之后每次带同一来源和服务端游标。仅在独立、获准的验收中使用。任一路径被拒、限流、需要验证时停止，不能换接口重试。msg list --seconds 5 仍可汇总短时来信，不能与 --source 或 --cursor 同用。
- 参考 pyxianyu 6d66603 的 README（list_newest）与 src、tests 不一致。源码没有这个方法，未使用 README 提到的 listNewest。docs/mtop_taobao_idlemessage_pc_session_sync.md 记录了网页请求，部分响应及翻页字段来自前端推断。docs/api_gap_analysis.md §4.1 的 listNewestPagination 尚待验证。两条查询均经离线模拟，真实可用性、历史覆盖范围与置顶顺序待核对。缺失的对方、摘要、未读数或时间显示 null。不会自动拉取每个会话的消息。需要内容时使用 msg history 加数字会话 ID。
- item edit 支持 --price（元，精确到分）、--title、--text。item downshelf、reshelf、polish 分别下架、重新提交、擦亮。全部需要确认，禁止在只读验收运行。核对卖家、ID 和状态，编辑时从 editDetail 白名单保留字段，拒绝多规格。当前假设 0 在售、2 下架，重上架沿用 edit，参考项目也缺成功样本。状态、类目限制、字段保留及实际效果都未经真人验证。失败或结果不明先到官方页面核实，不能自动重试。
- 扫码使用隔离会话读取官方表单，只解析 JSON，复用同组字段。官方二次验证保持人工扫码，限制 HTTPS 来源、回调路径、跳转和轮询，核对登录身份后保存。未知页面、状态及跨会话跳转会停止。关闭闲鱼 HTTP 调试 URL 输出，保留原有本机二维码缓存和终端显示。不要转发 stderr、缓存或原始响应。无需为此次验收重新扫码。退出仍由核心 auth logout 处理，会删除本地凭证。

## 恢复源码、构建和更新

从交付目录恢复增量 Git bundle，需先获取上游基线。若已有维护分支，请新建临时分支比较，避免覆盖。

```sh
git clone https://github.com/cv-cat/catbus.git source
cd source
git remote rename origin upstream
git bundle verify ../xianyu.bundle
git fetch ../xianyu.bundle refs/heads/iver/0.3.0
git switch -c iver/0.3.0 FETCH_HEAD
npm ci --ignore-scripts
npm run typecheck
npm test -- tests/xianyu tests/registry tests/skill
npm pack
```

全量测试需要可写的临时 CATBUS_HOME。将 npm 的 @cv-cat/catbus-assets-jd 和 @cv-cat/catbus-assets-ocr（均为 0.1.0）各自的 models 目录放到对应 packages/assets-*/ 下后运行 npm test。模型不提交。

GitHub fork 为 https://github.com/iverwong/catbus ，将 origin 指向该 fork，先 fetch 检查同名分支，再正常 push 维护分支，不强推。每次上游更新先 git fetch upstream --tags，比较 git diff v0.3.0..目标标签，在新评估分支 git merge --no-commit --no-ff 目标标签。复核登录、签名、命令注册和凭证持久化，更新版本号与能力表，重新跑离线测试、打包和生产只读验收。单独批准后再合并维护分支，不自动跟随 master。
