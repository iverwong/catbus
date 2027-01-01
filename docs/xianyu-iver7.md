# 0.3.0-iver.7 闲鱼个人账号能力与验收

本版只新增卖家主页商品读取，复用现有登录、签名和分页。第三方代码仅作协议核对，未引入运行依赖。下表实测指 Dot 之前的反馈。本轮没有使用账号。

| 功能 | 当前状态 | 限制和下一步 |
| --- | --- | --- |
| 登录、本人身份、搜索 | 已有实测 | iver.6 两阶段验证、本人身份与六组搜索成功。工作区重建后会话丢失，本版未处理持久化 |
| 本人商品 | 已有实测 | item list 两页 20+3 件，主页可见范围，可能缺下架商品 |
| 商品详情 | 已实现，未提供真机结果 | item get 可取卖家引用，ID 可用于本版查询 |
| 卖家主页商品、在售 | 新增，离线通过 | user items 按页取主页可见卡片。--on-sale 只留数字或字符串 0，跳过未知状态。第三方商品不填本人管理状态 |
| 卖家资料、评价 | 部分及缺失 | user get 仅 me。商品作者不等于完整主页。SDK 有 listReceivedRates 请求，缺响应及买卖角色、分页、权限验证，未接入 |
| 收藏列表、收藏与取消 | 缺失 | user collects、item collect 和 uncollect 无处理器。商品想要人数不能代表本人收藏，缺可靠读接口及结果样例 |
| 会话目录 | 部分，未真机验收 | msg list 默认网页摘要，--source newest 为实验性 WS 查询，--seconds 仅新来信。置顶、翻页、历史覆盖待核。访问被拒时停止，不能换接口重试 |
| 消息历史、监听与发送 | 已实现，未真机验收 | msg history 需会话 ID，和会话目录分开。msg listen 与 msg send 已有处理器，本轮均未运行。标已读、撤回、删除未接入 |
| 订单列表与详情 | 缺失 | SDK 有 listSoldOrders 商家卖出和 getOrderDetail，未证实普通个人卖家授权、返回字段和脱敏范围。买入列表缺依据 |
| 售后状态 | 缺失 | SDK 的 listRefunds 属 merchant 接口，需核实个人范围、争议枚举和订单关联。未接入 |
| 编辑、改价、下架、擦亮 | 部分，未真机验收 | item edit、downshelf、polish 需确认。编辑只覆盖简单商品，拒绝多规格，字段保留和实际效果待核 |
| 重新上架 | 实验性，未真机验收 | item reshelf 复用编辑提交，缺成功样例 |
| 发布 | 已有处理器，未真机验收 | item publish 有图文、价格、运费等，类目、地址与最终效果未核实。删除未实现 |

## 使用与验收

按 README 安装到独立目录。仅供以后已有正式会话且获授权时使用，无需重新扫码。用实际卖家 ID 替换示例数字。

```sh
"$B" xianyu user items --help
"$B" xianyu user items 789
"$B" xianyu user items 'https://www.goofish.com/personal?userId=789' --on-sale
"$B" xianyu user items 789 --on-sale --cursor 2
"$B" xianyu user items me
```

1. 先核对数字 ID 与官网主页链接指向同一人，商品标题、价格、作者与官网一致。只解析链接参数，不访问输入链接。无显式作者时采用请求的主页 ID，显式冲突的卡片丢弃。若平台混入无作者推荐，归属可能不准确。
2. 对照官网在售分组。每次请求 20 条，筛选后可为空，按 page.has_more 判断，续页必须保持卖家与筛选条件，原样传入 page.cursor。对照两页是否重复或遗漏，再考虑 --limit。暂不支持分组游标。
3. 对照 me 与 item list。权限拒绝、限流、身份验证或结构异常立即停止。不要分享原始响应、个人信息、游标或会话数据。私信、订单、写入均不在本轮验收范围。
4. 查看同款重复、型号跨度、描述与使用痕迹，作为个人自用的线索。单凭在售数量、价格或评价不能认定卖家身份。

## 公开依据与许可

- [pyxianyu 主页接口记录](https://github.com/DoLovya/pyxianyu/blob/6d666037df8d007443c0d8a83df0b928b57d9a0b/docs/mtop_idle_web_xyh_item_list.md) 描述指定用户参数、卡片、状态及分组，仅明确实测本人。[同版文档](https://github.com/DoLovya/pyxianyu/tree/6d666037df8d007443c0d8a83df0b928b57d9a0b/docs) 含网页会话、编辑、下架、擦亮记录。MIT。README 的 list_newest 在该版源码未找到同名实现。
- [DoLovya MCP](https://github.com/DoLovya/xianyu-mcp-server/tree/0c5ab05892370ad01947120ed802a6c225c886e5) 封装 pyxianyu，不作为独立验证。LICENSE 标注 GPLv3，未复制代码。
- [EarthChen API](https://github.com/EarthChen/xianyu-sdk-ts/blob/abbc1cef89ad5fc1fa1790544adc5691048a1fb4/docs/API.md) 与 [请求定义](https://github.com/EarthChen/xianyu-sdk-ts/blob/abbc1cef89ad5fc1fa1790544adc5691048a1fb4/src/api/orders.ts) 仅供核对，package.json 标 MIT，未见独立许可证。
- [闲鱼合作方服务端文档](https://open.goofish.com/doc/development/dev/server.html) 说明合作方小程序涉及淘宝开放平台授权及聚石塔部署、数据存储要求。该范围不能外推至普通个人网页会话。未确认有覆盖上述订单和售后的个人开放权限。第三方网页请求记录不代表官方授权。

## 离线验证

- 使用临时目录和模拟 HTTP，运行类型检查、注册表文档生成和全量测试。卖家商品用例覆盖作者冲突、在售筛选、空页继续、本人别名、上游结构变化及错误链接零请求。
- 离线安装候选 npm 包后以实际可执行文件运行。模拟普通列表返回 3 件，主页链接加 --on-sale 返回 1 件，非法用户参数返回 USAGE，退出码 2。全流程只用合成数据。
