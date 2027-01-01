# 闲鱼本人订单 · 0.3.0-iver.8

独立入口 catbus-orders 只处理本人合法取得、主动整理的本地文件。无需平台会话，不加载 Catbus 账号、网络客户端或配置。无法自动拉取或核实订单归属、记录完整性及交易真实性。一个文件只放一个账号的记录。安装见 README。Node 24.15+，本轮验证平台为 Linux。

## 用合成数据验收

在解压目录执行，输出文件必须尚不存在。

```sh
B=./candidate/node_modules/.bin/catbus-orders
"$B" import examples/xianyu-orders.tsv sample.json
"$B" list sample.json --direction buy --keyword 耳机
"$B" list sample.json --direction sell --limit 2
"$B" list sample.json --direction sell --limit 2 --cursor 2
"$B" list sample.json --status unknown
"$B" get sample.json 90071992547409931237
```

应导入 4 条，买入匹配 1 条，卖出两页分别 2 条和 1 条。第二页相机状态 unknown，金额 null。书籍实收 8.00。重复导入到同一路径返回 EEXIST。list 和 get 也能直接读取输入文件，省去导入。get 只显示本地已提供的字段。未找到退出 1，参数、文件、校验或冲突错误退出 2。

## 整理本人记录

在官方「我买到的」「我卖出的」手工核对订单详情。按 [样例](examples/xianyu-orders.tsv) 制作 UTF-8 制表符分隔文本，首行列序固定，单元格不含制表符或换行，空值保留分隔符。也可提供 JSON 数组，字段名相同，除 null 外全部用字符串，禁止额外字段。没有假设闲鱼提供这种导出格式。

| 字段 | 取值 |
| --- | --- |
| direction | buy 买入，sell 卖出 |
| order_id | 真实订单号，1 至 40 位正整数字符串，不带前导零。表格中先将整列设为文本，避免精度丢失 |
| item_id | 可空的商品编号，不能代替订单号 |
| title | 商品名称，最多 500 字符 |
| status | 原始状态或 null。仅明确交易成功或交易完成映射 completed，待评价单列。无法识别或缺失归 unknown，保留原文。筛选枚举见 --help |
| actual_yuan | 买家实际支付或卖家实际到账人民币，非负，两位以内小数。缺失填 null，保留明确的零。不用标价、应付或总价代替，不自动抵扣退款 |
| created_at | 订单创建时间，带时区的 ISO 8601 或 null。输出 UTC，精度为毫秒，不用付款或发货时间代替 |

每单一行，多商品需先按订单整理。完整一致的重复记录合并，同号不同内容整批拒绝，手动核对后另存新快照。每次读取完整文件，输入和导入结果各限 16 MiB。按创建时间倒序、缺失最后、同时间按订单号字符串排序。先过滤再分页，limit 为 1 至 100，默认 20。原样使用 page.cursor，文件或条件改变后从头开始。关键词匹配标题。导入文件为明文，Linux 新文件权限 0600。不要放进仓库、同步目录或共享日志。查询输出含订单号，命令行参数也可能进入 shell 历史。不要提供地址、电话、支付凭据或 Cookie。

## 接口证据与限制

- OpenCLI [orders](https://github.com/vecyang1/opencli-plugin-goofish/blob/c89e32caf4b456c2200ae9eab8840fbab0fbd437/clis/goofish/orders.js) 从买入页面滚动取卡片，缺编号可能拼接商品 ID，未知状态可能归完成。[sold](https://github.com/vecyang1/opencli-plugin-goofish/blob/c89e32caf4b456c2200ae9eab8840fbab0fbd437/clis/goofish/sold.js) 读取主页商品，不能据此证明真实成交、实收或订单号。AGPLv3。
- EarthChen [订单同步](https://github.com/EarthChen/xianyu-sdk-ts/blob/abbc1cef89ad5fc1fa1790544adc5691048a1fb4/src/api/order-sync.ts) 有商家卖出列表、分页、按订单号去重和详情解析，金额有总价及不同费用字段，不能直接视为买家实付或卖家实收。未证明普通买卖双方权限。包标 MIT。
- [xianyu-Plus 普通卖家逻辑](https://github.com/najiuwanan/xianyu-Plus/blob/20364a25573f1635d2ab32451d5be5c2e418ef9a/src/main/java/com/xianyusmart/service/impl/OrderServiceImpl.java#L495) 单独区分订单号与商品号，并复核状态，但只查第一页待发货，不能证明全量历史或买入授权。PolyForm Noncommercial 1.0.0。
- [pyxianyu](https://github.com/DoLovya/pyxianyu/blob/6d666037df8d007443c0d8a83df0b928b57d9a0b/docs/api_gap_analysis.md) 的下单预览和创建不等于历史记录查询。MIT。以上只核对公开行为，未复制实现。
- [官方隐私政策](https://terms.goofish.com/legal-agreement/terms/suit_bu1_taobao/suit_bu1_taobao202103021554_43790.html) 支持本人查看订单。[法律声明](https://terms.alicdn.com/legal-agreement/terms/suit_bu1_taobao/suit_bu1_taobao202103061039_91765.html) 对第三方自动化要求事先明确书面许可与必要评估。[合作方接入](https://open.goofish.com/doc/development/dev/server.html) 另有授权和部署要求。

OrderSource 仅定义方向、游标分页和按单查询契约，没有线上实现。未来需确认平台许可、账号授权范围、本人归属、字段与金额语义、历史覆盖和分页终止条件后再接入，缺失或拒绝时停止。iver.7 二次扫码后的云端网络策略拦截单独记录，未归因于登录代码，未重试。
