import { z } from 'zod'
import {
  allowsModel,
  channelOrders,
  channelOutletPolicies,
  channelPolicies,
  channelProtocols,
  defaultChannelId,
  type Channel,
  type KeyScope,
} from '../src/lib/workspace.ts'
import { type Config, idField, modelField, Problem, requireThat } from './config.ts'
import type { APIKey } from './repository.ts'
import { requireResourceSlot } from './resource-quotas.ts'
import { type Store, id } from './store.ts'
import { pausedUpstreams, upstreamUrl } from './upstreams.ts'
import type { ChannelTraffic } from './channel-routing.ts'

export const channelIdField = z.union([
  idField,
  z.literal('default-api'),
  z.literal('default-chatgpt'),
])
const unique = (values: string[]) => values.length === new Set(values).size
const models = z.array(modelField).max(256).refine(unique)
const maxConcurrency = z.number().int().min(0).max(1000)
export const keyPermissions = z.strictObject({
  channelIds: z.array(channelIdField).min(1).max(64).refine(unique),
  models,
  maxConcurrency,
})
const fields = {
  name: z.string().trim().min(1).max(40),
  priority: z.number().int().min(0).max(1000).default(100),
  weight: z.number().int().min(1).max(1000).default(1),
  models: models.default([]),
  maxConcurrency: maxConcurrency.default(0),
  order: z.enum(channelOrders).default('inherit'),
  policy: z.enum(channelPolicies).default('inherit'),
  outletPolicy: z.enum(channelOutletPolicies).default('inherit'),
}
const create = z.strictObject({
  ...fields,
  order: z.enum(channelOrders).optional(),
  scope: z.enum(['api', 'chatgpt']),
  upstreamId: z.string().min(1).max(64).optional(),
  protocol: z.enum(channelProtocols).optional(),
})
const edit = z.strictObject({ id: channelIdField, ...fields })
const confirm = z.strictObject({ id: channelIdField, confirm: z.literal(true) })
export type ChannelRecord = Omit<
  Channel,
  'accountIds' | 'availableModels' | 'inFlight' | 'requests' | 'tokens'
>
type Row = Omit<ChannelRecord, 'models' | 'enabled'> & { models: string; enabled: number }

export function listChannels(db: Store, owner: string, scope?: KeyScope) {
  return db
    .all<Row>(
      `SELECT id,name,scope,upstreamId,protocol,enabled,priority,weight,maxConcurrency,
       models,accountOrder AS "order",errorPolicy AS policy,outletPolicy
     FROM channels WHERE owner=? AND (? IS NULL OR scope=?) ORDER BY rowid`,
      owner,
      scope ?? null,
      scope ?? null,
    )
    .map((row): ChannelRecord => ({
      ...row,
      enabled: !!row.enabled,
      models: models.parse(JSON.parse(row.models)),
    }))
}

function getChannel(db: Store, owner: string, channelId: string, scope?: KeyScope) {
  const channel = listChannels(db, owner, scope).find((item) => item.id === channelId)
  requireThat(channel, 404, '未找到该渠道')
  return channel
}

export function apiChannel(db: Store, owner: string, channelId: string = defaultChannelId('api')) {
  return getChannel(db, owner, channelId, 'api')
}

export function validateGrants(
  db: Store,
  owner: string,
  scope: KeyScope,
  ids: string[],
  previous: string[] = [],
) {
  const paused = pausedUpstreams(db)
  const choices = listChannels(db, owner, scope)
  for (const id of ids) {
    const channel = choices.find((item) => item.id === id)
    requireThat(channel, 400, '请选择当前工作空间中与密钥类型一致的渠道')
    requireThat(
      (channel.enabled && !paused.has(channel.upstreamId)) || previous.includes(id),
      409,
      '不能新增已停用的渠道授权',
    )
  }
}

export function permittedChannels(db: Store, key: APIKey, model?: string) {
  const paused = key.scope === 'api' ? pausedUpstreams(db) : undefined
  const allowed = listChannels(db, key.owner, key.scope).filter(
    (c) => c.enabled && !paused?.has(c.upstreamId) && key.channelIds.includes(c.id),
  )
  if (model === undefined) return allowed
  requireThat(allowsModel(key.models, model), 403, '此密钥不允许使用该模型', 'model_denied')
  requireThat(allowed.length, 503, '密钥授权的渠道均已停用', 'no_channel')
  const matches = allowed.filter((c) => allowsModel(c.models, model))
  requireThat(matches.length, 403, '授权渠道不允许使用该模型', 'model_denied')
  return matches
}

function checkScope(scope: KeyScope, local: boolean) {
  requireThat(scope === 'api' || local, 403, '当前访问方式不允许管理 ChatGPT 套餐渠道')
}

function channelValues(scope: KeyScope, values: z.infer<typeof edit> | z.infer<typeof create>) {
  const {
    name,
    priority,
    weight,
    maxConcurrency,
    models,
    order = scope === 'api' ? 'round_robin' : 'inherit',
    policy,
    outletPolicy,
  } = values
  if (scope === 'api') {
    requireThat(
      ['inherit', 'round_robin', 'priority', 'least_concurrent'].includes(order),
      400,
      '普通 API 渠道不支持该调度方式',
    )
    requireThat(['inherit', 'account_pause'].includes(policy), 400, '普通 API 渠道不支持该异常策略')
  }
  return [
    name,
    priority,
    weight,
    maxConcurrency,
    JSON.stringify(models),
    order,
    policy,
    outletPolicy,
  ] as const
}

export function channelAction(
  db: Store,
  config: Config,
  traffic: ChannelTraffic,
  owner: string,
  path: string,
  input: unknown,
  local: boolean,
) {
  if (path === '/api/channels/create') {
    const values = create.parse(input)
    const { scope } = values
    checkScope(scope, local)
    const upstreamId = values.upstreamId ?? (scope === 'api' ? 'default' : 'chatgpt')
    const fixed =
      scope === 'api'
        ? db.one<{ protocol: 'responses' | 'chat_completions' }>(
            'SELECT protocol FROM managed_upstreams WHERE id=?',
            upstreamId,
          )
        : undefined
    const protocol =
      values.protocol ?? fixed?.protocol ?? (scope === 'api' ? 'responses' : 'chatgpt')
    requireThat((scope === 'chatgpt') === (protocol === 'chatgpt'), 400, '渠道类型与上游协议不一致')
    if (scope === 'api') {
      upstreamUrl(config, upstreamId, db)
      requireThat(!fixed || fixed.protocol === protocol, 400, '渠道协议与上游配置不一致')
    } else requireThat(upstreamId === 'chatgpt', 400, '套餐渠道仅支持官方端点')
    return db.atomic(() => {
      requireResourceSlot(db, owner, 'channels')
      const channelId = id()
      db.run(
        `INSERT INTO channels(owner,id,scope,upstreamId,protocol,name,priority,weight,maxConcurrency,models,accountOrder,errorPolicy,outletPolicy)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        owner,
        channelId,
        scope,
        upstreamId,
        protocol,
        ...channelValues(scope, values),
      )
      return { id: channelId }
    })
  }
  const { id: channelId } = z.object({ id: channelIdField }).parse(input)
  const channel = getChannel(db, owner, channelId)
  checkScope(channel.scope, local)
  if (path === '/api/channels/edit') {
    // 仅改名称时不能顺带解除原来的模型、出口或并发限制。
    const { name, priority, weight, maxConcurrency, models, order, policy, outletPolicy } = channel
    const values = edit.parse({
      name,
      priority,
      weight,
      maxConcurrency,
      models,
      order,
      policy,
      outletPolicy,
      ...z.record(z.string(), z.unknown()).parse(input),
    })
    db.run(
      `UPDATE channels SET name=?,priority=?,weight=?,maxConcurrency=?,models=?,accountOrder=?,errorPolicy=?,outletPolicy=?
      WHERE owner=? AND id=?`,
      ...channelValues(channel.scope, values),
      owner,
      channelId,
    )
    traffic.restrict(owner, channelId, values.models)
  } else if (path === '/api/channels/toggle') {
    const { enabled } = confirm.extend({ enabled: z.boolean() }).parse(input)
    if (enabled && channel.scope === 'api') upstreamUrl(config, channel.upstreamId, db)
    db.run('UPDATE channels SET enabled=? WHERE owner=? AND id=?', +enabled, owner, channelId)
    if (!enabled) traffic.stopChannel(owner, channelId)
  } else if (path === '/api/channels/delete') {
    confirm.parse(input)
    requireThat(channelId !== defaultChannelId(channel.scope), 409, '默认渠道不可删除')
    requireThat(
      !db.one(
        `SELECT 1 FROM accounts WHERE owner=? AND channelId=?
      UNION ALL SELECT 1 FROM chatgpt_pool WHERE owner=? AND channelId=? LIMIT 1`,
        owner,
        channelId,
        owner,
        channelId,
      ),
      409,
      '请先移出该渠道的全部账号',
    )
    requireThat(
      !db.one(
        'SELECT 1 FROM keys k,json_each(k.channelIds) c WHERE k.owner=? AND c.value=? LIMIT 1',
        owner,
        channelId,
      ),
      409,
      '请先解除所有密钥对该渠道的授权',
    )
    db.run('DELETE FROM channels WHERE owner=? AND id=?', owner, channelId)
  } else if (path === '/api/channels/move') {
    const { accountId } = confirm.extend({ accountId: idField }).parse(input)
    requireThat(channel.enabled, 409, '请先启用目标渠道')
    if (channel.scope === 'api') upstreamUrl(config, channel.upstreamId, db)
    const current = db.one<{ channelId: string }>(
      channel.scope === 'api'
        ? 'SELECT channelId FROM accounts WHERE owner=? AND id=?'
        : 'SELECT channelId FROM chatgpt_pool WHERE owner=? AND profileId=?',
      owner,
      accountId,
    )
    requireThat(current, 404, '未找到该类型的入池账号')
    const from = getChannel(db, owner, current.channelId, channel.scope)
    requireThat(from.upstreamId === channel.upstreamId, 409, '账号只能在相同上游的渠道之间移动')
    requireThat(from.protocol === channel.protocol, 409, '跨协议需要重新接入并质检')
    requireThat(current.channelId !== channelId, 409, '该账号已在目标渠道中')
    db.atomic(() => {
      if (channel.scope === 'api') {
        db.run(
          'UPDATE accounts SET channelId=? WHERE owner=? AND id=?',
          channelId,
          owner,
          accountId,
        )
        db.run('DELETE FROM bindings WHERE owner=? AND accountId=?', owner, accountId)
      } else {
        // 调回原渠道也不能继续发送旧的 turn-state。
        db.run(
          'UPDATE chatgpt_pool SET channelId=?,membership=? WHERE owner=? AND profileId=?',
          channelId,
          id(),
          owner,
          accountId,
        )
      }
    })
    traffic.stopAccount(owner, channel.scope, accountId)
  } else throw new Problem(404, '未找到渠道操作')
  return {}
}
