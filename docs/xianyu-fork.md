# Catbus 闲鱼维护版 0.3.0-iver.11 候选版

本轮仅验收 [WebSocket 握手诊断](xianyu-wss-iver11.md)。保留 [历史查询](xianyu-history-iver10.md)、[登录脱敏日志](xianyu-login-iver9.md) 和 [离线订单工具](xianyu-orders.md)。不进行在线重试。
基于 cv-cat/catbus 的 v0.3.0（87dfce4），维护分支 iver/0.3.0。沿用 MIT 许可、原命令入口、凭证格式、账号隔离及签名客户端。没有新增运行时依赖。参考 DoLovya/pyxianyu 6d66603（MIT）和 EarthChen/xianyu-sdk-ts abbc1ce（package.json 声明 MIT，未见独立许可证），只核对接口，没有引入其源码或运行时。

## 安装与回滚

使用 Node 24.15+ 的 24.x 版本。在解压交付包的目录执行以下命令，独立安装，不覆盖现有 Catbus。

```sh
sha256sum -c SHA256SUMS
npm install --prefix ./candidate --ignore-scripts ./catbus-cli-0.3.0-iver.11.tgz
B=./candidate/node_modules/.bin/catbus
"$B" --version
./candidate/node_modules/.bin/catbus-orders --help
```

本轮不要调用线上命令。独立安装不改变现有服务，停用时保留自己的数据文件并停止使用候选路径即可。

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
