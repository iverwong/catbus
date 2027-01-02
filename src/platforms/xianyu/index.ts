import { z } from 'zod'
import { filter, visibility } from '../../core/options.js'
import { definePlatform, handlers } from '../../core/registry.js'

/** 懒加载 web 端的 handler：只有执行到这条命令时才加载实现。 */
const { h, impl } = handlers(() => import('./web/commands.js'))

function change(name: 'itemDownshelf' | 'itemEdit' | 'itemPolish' | 'itemReshelf', summary: string, options: Record<string, z.ZodType> = {}) {
  return impl('partial', name, {
    summary,
    args: [{ name: 'item', summary: '商品 ID' }],
    auth: 'required',
    output: '{id}',
    confirm: true,
    options,
  })
}

export default definePlatform({
  id: 'xianyu',
  name: '闲鱼',
  aliases: ['goofish', 'xy'],
  item: '闲置商品',
  endpoints: {
    web: {
      login: { methods: ['qrcode', 'cookie'], default: 'qrcode' },
      commands: {
        'auth login': impl('full', 'authLogin'),
        'auth status': impl('full', 'authStatus', { options: { diagnose: z.boolean().optional().describe('仅返回脱敏认证阶段及状态') } }),

        'user get': impl('partial', 'userGet', { note: '只支持 me；查询他人规划中' }),
        'user items': impl('partial', 'userItems', {
          auth: 'required',
          note: '卖家数字 ID、闲鱼主页链接或 me，--on-sale 仅返回明确在售商品',
          options: { onSale: z.boolean().optional().describe('只保留本页明确在售的商品') },
        }),
        'user collects': 'none',
        'user follow': 'none',
        'user unfollow': 'none',

        'item get': impl('full', 'itemGet'),
        'item search': impl('partial', 'itemSearch', { options: { sort: filter.sort('general', 'price_asc', 'price_desc', 'latest') } }),
        'item related': 'none',
        'item list': impl('partial', 'itemList', { note: '当前账号主页可见商品' }),
        'item edit': change('itemEdit', '编辑在售商品或改价', {
          title: z.string().trim().min(1).optional(),
          text: z.string().trim().min(1).optional(),
          price: z.number().positive().optional(),
        }),
        'item downshelf': change('itemDownshelf', '下架商品'),
        'item reshelf': change('itemReshelf', '重新提交下架商品'),
        'item polish': change('itemPolish', '擦亮商品'),
        'item collect': 'none',
        'item uncollect': 'none',
        'item publish': impl('full', 'itemPublish', {
          supports: ['title', 'text', 'image', 'visibility', 'price'],
          options: {
            // 商品发布即上架，没有「仅自己可见」
            visibility: visibility('public'),
            shipping: z
              .enum(['free', 'distance', 'fixed', 'none'])
              .default('free')
              .describe('运费：free 包邮、distance 按距离计费、fixed 一口价、none 无需邮寄'),
            postage: z.number().nonnegative().optional().describe('一口价运费（元），配合 --shipping fixed'),
            pickup: z.boolean().optional().describe('支持自提'),
            originalPrice: z.number().positive().optional().describe('原价（元），配合 --price'),
          },
        }),
        'item delete': 'none',
        'item categories': 'none',

        'feed list': { upstream: 'none', options: { kind: filter.kind('recommend') } },

        'keyword suggest': 'none',

        'msg list': impl('partial', 'msgList', {
          summary: '会话目录（不保证时间顺序）',
          note: '默认读取会话摘要，--source newest 使用实验性 WS 分页，--seconds 只监听新来信',
          options: { source: z.enum(['sync', 'newest']).optional(), seconds: z.number().int().min(1).max(60).optional() },
        }),
        'msg inquiries': impl('partial', 'msgInquiries', {
          summary: '核对本人在售商品的部分来信（目录首屏，最多两个匹配会话）',
          args: [{ name: 'item', summary: '本人在售商品数字 ID' }],
          auth: 'required',
          output: '{coverage,matched_count,conversations}',
          options: {
            maxChats: z.number().int().min(1).max(2).default(1).describe('最多读取几个匹配会话首屏'),
            since: z.string().regex(/^[a-f0-9]{64}\.[a-f0-9]{64}(,[a-f0-9]{64}\.[a-f0-9]{64}){0,19}$/).optional().describe('同账号同商品的检查点，多个以逗号分隔'),
          },
        }),
        'msg recent': impl('partial', 'msgRecent', {
          summary: '单会话首屏，按已见消息 ID 检查增量（不推断未读）',
          args: [{ name: 'conversation', summary: '会话 ID' }],
          auth: 'required',
          output: '{state,latest,checkpoint,incoming_since}',
          options: { sinceId: z.string().regex(/^[a-zA-Z0-9_.:-]{1,128}$/).optional().describe('上次同账号同会话的 checkpoint') },
        }),
        'msg history': impl('full', 'msgHistory'),
        'msg send': impl('full', 'msgSend', {
          note: '--to 不带 --item 时按上游的默认商品建会话；--to 加 --item 就这件商品联系对方（卖家可以联系买家）',
        }),
        'msg listen': impl('full', 'msgListen'),
        'msg read': 'none',
        'msg revoke': 'none',
        'msg delete': 'none',

        'media upload': impl('full', 'mediaUpload'),

        'history list': 'none',
      },
    },
    app: 'planned',
    pc: 'planned',
  },
})
