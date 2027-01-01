import { randomUUID } from 'node:crypto'
import { CatbusError } from '../../../core/errors.js'
import type { HandlerContext as Ctx } from '../../../core/registry.js'
import { paged } from '../../../core/toolkit.js'
import { itemInfo, market } from './api.js'
import { xianyu } from './client.js'
import { item } from './normalize.js'
import { resolveItem } from './resolve.js'

const sorts: Record<string, [string, string]> = {
  general: ['', ''],
  latest: ['publishTime', 'desc'],
  price_asc: ['price', 'asc'],
  price_desc: ['price', 'desc'],
}
function page(ctx: Ctx) {
  const p = Number(ctx.cursor ?? 1)
  if (!Number.isSafeInteger(p) || p < 1) throw new CatbusError('USAGE', 'cursor 必须是正整数页码')
  return p
}

export function cards(rows: unknown, myId = '', owner = myId, onSale = false) {
  if (!Array.isArray(rows)) throw new CatbusError('UPSTREAM', '未识别的商品列表')
  let recognized = false
  const items = rows.flatMap((row) => {
    const card = row?.data?.item?.main?.exContent ?? row?.cardData ?? row?.itemDO ?? row
    if (owner && owner !== myId && [card?.sellerId, card?.userId].some((v) => v != null && String(v) !== owner)) return []
    const id = card?.itemId ?? card?.id
    if (!id) return []
    recognized = true
    if (onSale && ![0, '0'].includes(card.itemStatus)) return []
    const price = Array.isArray(card.price)
      ? card.price
          .map((p: any) => p.text)
          .join('')
          .replace(/[^0-9.]/g, '')
      : card.price
    return [
      item(
        {
          itemDO: {
            ...card,
            itemId: id,
            sellerId: card.sellerId ?? card.userId ?? owner,
            soldPrice: card.soldPrice ?? card.priceInfo?.price ?? card.detailParams?.soldPrice ?? price,
            imageInfos: card.imageInfos ?? ((card.picUrl ?? card.picInfo?.picUrl) ? [{ url: card.picUrl ?? card.picInfo.picUrl }] : []),
          },
          sellerDO: { nick: card.userNickName },
        },
        myId,
      ),
    ]
  })
  if (rows.length && !recognized) throw new CatbusError('UPSTREAM', '商品卡片结构已变化')
  return items
}

export async function itemSearch(ctx: Ctx) {
  const x = xianyu(ctx)
  x.requireLogin()
  const p = page(ctx)
  const [sortField, sortValue] = sorts[String(ctx.options.sort ?? 'general')]!
  const { data } = await market(x, 'mtop.taobao.idlemtopsearch.pc.search', {
    keyword: ctx.args.keyword,
    pageNumber: p,
    rowsPerPage: 20,
    sortField,
    sortValue,
    propValueStr: {},
    extraFilterValue: '{}',
    fromFilter: !!sortField,
    searchReqFromPage: 'pcSearch',
  })
  const results = cards(data?.resultList)
  return paged(results, p + 1, results.length > 0 && [true, 'true', 1].includes(data.hasNextPage ?? data.nextPage ?? data.resultList.length >= 20))
}

function profileId(input: string, self: string) {
  if (input === 'me') return self
  const id = /^(\d+)(?:@goofish)?$/.exec(input)?.[1]
  if (id) return id
  if (URL.canParse(input)) {
    const url = new URL(input)
    const ids = url.searchParams.getAll('userId')
    if (
      url.origin === 'https://www.goofish.com' &&
      url.pathname === '/personal' &&
      !url.username &&
      !url.password &&
      ids.length === 1 &&
      /^\d+$/.test(ids[0]!)
    )
      return ids[0]!
  }
  throw new CatbusError('USAGE', '请提供卖家数字 ID、闲鱼主页链接或 me')
}

export function itemList(ctx: Ctx) {
  return profileItems(ctx, 'me')
}

export function userItems(ctx: Ctx) {
  return profileItems(ctx, ctx.args.user ?? '')
}

async function profileItems(ctx: Ctx, input: string) {
  const x = xianyu(ctx)
  x.requireLogin()
  const userId = profileId(input.trim(), x.myId)
  const p = page(ctx)
  const { data } = await market(x, 'mtop.idle.web.xyh.item.list', { userId, pageNumber: p, pageSize: 20, needGroupInfo: p === 1 })
  const rows = data?.cardList
  const results = cards(rows, x.myId, userId, ctx.options.onSale === true)
  // A page without matches can still have a next page.
  return paged(results, p + 1, rows.length > 0 && [true, 'true', 1].includes(data.nextPage))
}

const fields =
  'attribute_biz_line bizcode bucketId canBargain defaultPrice freebies itemStatus itemTypeStr quantity scene simpleItem supportBargainPrice topics asyncSecurityInfo baseParams itemAddrDTO itemCatDTO itemGroupDTO itemPostFeeDTO itemPriceDTO itemTextDTO itemTopicParams yhbItemInfoDTO imageInfoDOList itemLabelExtList itemProperties itemSkuList userRightsProtocols'.split(
    ' ',
  )
export function editPayload(id: string, d: any, options: Ctx['options'], reshelf: boolean) {
  if (
    String(d?.itemId ?? d?.id) !== id ||
    !d.itemTextDTO?.desc ||
    !d.itemPriceDTO?.priceInCent ||
    !d.imageInfoDOList?.length ||
    d.itemSkuList?.length ||
    String(d.itemStatus) !== (reshelf ? '2' : '0')
  )
    throw new CatbusError('UNSUPPORTED', '商品状态、规格或编辑资料不符合要求，已停止')
  const payload = Object.fromEntries(fields.filter((k) => Object.hasOwn(d, k)).map((k) => [k, d[k]]))
  const { price, title, text } = options
  if (price != null) {
    const cents = Number(price) * 100
    if (!Number.isSafeInteger(Math.round(cents)) || cents < 1 || Math.abs(cents - Math.round(cents)) > 1e-7)
      throw new CatbusError('USAGE', '价格须精确到分')
    payload.itemPriceDTO = { ...d.itemPriceDTO, priceInCent: String(Math.round(cents)) }
  }
  payload.itemTextDTO = { ...d.itemTextDTO, ...(title ? { title } : {}), ...(text ? { desc: text } : {}) }
  return {
    ...payload,
    itemId: id,
    sourceId: d.sourceId || id,
    uniqueCode: randomUUID().replaceAll('-', ''),
    bizcode: d.bizcode || 'pcMainPublish',
    publishScene: d.publishScene || 'pcMainPublish',
  }
}

export function itemDownshelf(ctx: Ctx) {
  return itemChange(ctx, 'downshelf')
}
export function itemEdit(ctx: Ctx) {
  return itemChange(ctx, 'edit')
}
export function itemPolish(ctx: Ctx) {
  return itemChange(ctx, 'polish')
}
export function itemReshelf(ctx: Ctx) {
  return itemChange(ctx, 'reshelf')
}
async function itemChange(ctx: Ctx, action: 'downshelf' | 'edit' | 'polish' | 'reshelf') {
  const x = xianyu(ctx)
  x.requireLogin()

  if (action === 'edit' && !['title', 'price', 'text'].some((k) => ctx.options[k] != null))
    throw new CatbusError('USAGE', '需要 --title、--text 或 --price')
  const id = await resolveItem(x, ctx.args.item!)
  const owner = x.myId
  const detail = (await itemInfo(x, id)).data
  if (String(detail?.sellerDO?.sellerId ?? detail?.itemDO?.sellerId) !== owner || String(detail?.itemDO?.itemId ?? detail?.itemDO?.id) !== id)
    throw new CatbusError('AUTH_REQUIRED', '无法确认当前账号是卖家')
  if (String(detail.itemDO.itemStatus) !== (action === 'reshelf' ? '2' : '0')) throw new CatbusError('UNSUPPORTED', '请在官方应用核对商品状态')
  const simple = action === 'polish' || action === 'downshelf'
  const data = simple ? { itemId: id, sellerId: owner } : (await market(x, 'mtop.idle.pc.idleitem.editDetail', { itemId: id })).data
  if (x.myId !== owner || String(data?.itemId ?? data?.id) !== id || String(data.sellerId ?? data.userId ?? x.myId) !== x.myId)
    throw new CatbusError('AUTH_REQUIRED', '商品与当前账号不匹配')
  const result = simple
    ? await market(x, 'mtop.taobao.idle.item.' + action, { itemId: id }, '2.0')
    : await market(x, 'mtop.idle.pc.idleitem.edit', editPayload(id, data, ctx.options, action === 'reshelf'))
  if (result.data !== true && ![true, 'true'].includes(result.data?.success)) throw new CatbusError('UPSTREAM', '操作未确认，请在官方页面核对后再试')
  return { id }
}
