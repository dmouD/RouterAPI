import { z } from 'zod'
import {
  adminModelsSchema,
  adminUpstreamsSchema,
  upstreamCheckSchema,
  upstreamProtocols,
  upstreamNameKey,
  canAdmin,
  type ModelRule,
} from '../src/lib/workspace.ts'
import { recordAdminAction } from './admin-common.ts'
import { adminAccess } from './admin-permissions.ts'
import { idField, modelField, nameField, requireThat } from './config.ts'
import { modelDirectory, modelRules } from './model-directory.ts'
import { lineById, storedLine } from './repository.ts'
import type { Resources } from './resources.ts'
import { id, type Store } from './store.ts'
import { through, readUpstream, parseUpstreamModels } from './transport.ts'
import { managedUrl, managedUpstreams, upstreamOptions } from './upstreams.ts'

const version = z.int().positive()
const identify = { id: idField, version }
const removal = z.strictObject({ ...identify, confirm: z.literal(true) })
const sourceId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/)
const upstreamFields = {
  name: nameField.refine((s) => !/[\p{Cc}\p{Cf}]/u.test(s)),
  url: z.string().trim().max(2048).transform(managedUrl),
  protocol: z.enum(upstreamProtocols),
}
const upstreamInput = z.union([
  z.strictObject(upstreamFields),
  z.strictObject({
    ...upstreamFields,
    ...identify,
    enabled: z.boolean(),
    confirm: z.literal(true),
  }),
])
const modelInput = z.union([
  z.strictObject({
    upstreamId: sourceId,
    name: modelField,
    target: modelField,
    enabled: z.boolean(),
    confirm: z.literal(true),
  }),
  z.strictObject({
    ...identify,
    target: modelField,
    enabled: z.boolean(),
    confirm: z.literal(true),
  }),
])
const planName = 'ChatGPT 官方套餐'

function referenced(db: Store, upstreamId: string) {
  return (
    db.one('SELECT 1 FROM channels WHERE upstreamId=? LIMIT 1', upstreamId) ||
    db.one('SELECT 1 FROM model_rules WHERE upstreamId=? LIMIT 1', upstreamId)
  )
}

function referenceCounts(db: Store) {
  const rows = db.all<{ upstreamId: string; channels: number; models: number }>(
    `SELECT upstreamId,sum(channels) AS channels,sum(models) AS models FROM (
       SELECT upstreamId,count(*) AS channels,0 AS models FROM channels GROUP BY upstreamId
       UNION ALL
       SELECT upstreamId,0 AS channels,count(*) AS models FROM model_rules GROUP BY upstreamId
     ) GROUP BY upstreamId`,
  )
  const byId = new Map(
    rows.map(({ upstreamId, channels, models }) => [upstreamId, { channels, models }]),
  )
  return (upstreamId: string) => byId.get(upstreamId) ?? { channels: 0, models: 0 }
}

export function adminUpstreams({ db, config }: Resources, actor: string, input: unknown) {
  z.strictObject({}).parse(input)
  const counts = referenceCounts(db)
  const items = upstreamOptions(config, db).map((item) => {
    const managed = 'protocol' in item
    return {
      id: item.id,
      name: item.name,
      host: new URL(item.url).host,
      origin: managed ? 'managed' : 'server',
      url: managed ? item.url : null,
      enabled: managed ? item.enabled : true,
      protocol: managed ? item.protocol : null,
      version: managed ? item.version : 0,
      ...counts(item.id),
    }
  })
  const data = adminUpstreamsSchema.parse({
    items: [
      ...items,
      {
        id: 'chatgpt',
        name: planName,
        host: '官方固定端点',
        enabled: true,
        origin: 'plan',
        url: null,
        version: 0,
        protocol: null,
        ...counts('chatgpt'),
      },
    ],
  })
  recordAdminAction(db, actor, 'upstreams')
  return data
}

function currentUpstream(db: Store, value: { id: string; version: number }) {
  const row = managedUpstreams(db).find((item) => item.id === value.id)
  requireThat(row, 404, '未找到可编辑的上游')
  requireThat(row.version === value.version, 409, '上游配置已变更，请刷新后重新确认')
  return row
}

export function saveUpstream(resources: Resources, actor: string, input: unknown) {
  const { db, config } = resources
  const value = upstreamInput.parse(input)
  const result = db.atomic(() => {
    const previous = 'id' in value ? currentUpstream(db, value) : undefined
    const enabled = 'enabled' in value ? value.enabled : true
    const { name, url, protocol } = value
    const key = previous?.id ?? id()
    requireThat(
      upstreamNameKey(name) !== upstreamNameKey(planName) &&
        !upstreamOptions(config, db).some(
          (item) =>
            item.id !== previous?.id && upstreamNameKey(item.name) === upstreamNameKey(name),
        ),
      409,
      '上游名称已使用，请更换名称',
    )
    const replaced = !!previous && (url !== previous.url || protocol !== previous.protocol)
    if (replaced) {
      requireThat(
        !referenced(db, key),
        409,
        '已有渠道或模型引用此上游。请新建上游并迁移，不能直接更换地址或协议',
      )
    }
    db.run(
      `INSERT INTO managed_upstreams(id,name,url,protocol,enabled,version) VALUES(?,?,?,?,?,1)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,url=excluded.url,protocol=excluded.protocol,
      enabled=excluded.enabled,version=managed_upstreams.version+1`,
      key,
      name,
      url,
      protocol,
      +enabled,
    )
    db.run('INSERT OR REPLACE INTO meta(name,value) VALUES(?,?)', 'upstream:' + key, url)
    const describe = (item: { name: string; url: string; protocol: string; enabled: boolean }) =>
      [item.name, new URL(item.url).host, item.protocol, item.enabled ? '启用' : '停用'].join(' · ')
    recordAdminAction(
      db,
      actor,
      'save-upstream',
      null,
      (previous ? describe(previous) + ' → ' : '新增 ') + describe({ ...value, enabled }),
    )
    return { id: key, stop: replaced || (!!previous?.enabled && !enabled) }
  })
  if (result.stop) resources.stopUpstream(result.id)
  return { id: result.id }
}

export function deleteUpstream(resources: Resources, actor: string, input: unknown) {
  const { db } = resources
  const value = removal.parse(input)
  db.atomic(() => {
    const row = currentUpstream(db, value)
    requireThat(!referenced(db, row.id), 409, '请先移除该上游关联的全部渠道和模型配置')
    db.run('DELETE FROM managed_upstreams WHERE id=?', row.id)
    db.run('DELETE FROM meta WHERE name=?', 'upstream:' + row.id)
    recordAdminAction(db, actor, 'delete-upstream', null, row.name + ' · ' + new URL(row.url).host)
  })
  resources.stopUpstream(value.id)
  return { id: value.id }
}

export async function checkUpstream(resources: Resources, actor: string, input: unknown) {
  const { db, config } = resources
  const value = z
    .strictObject({
      id: sourceId,
      version: z.int().nonnegative(),
      lineId: idField,
      confirm: z.literal(true),
    })
    .parse(input)
  resources.limiter.allow('upstream-check:' + actor, 12)
  const check = () => {
    requireThat(canAdmin(adminAccess(db, actor), 'upstreams'), 403, '上游管理权限已失效')
    const item = upstreamOptions(config, db).find((item) => item.id === value.id)
    requireThat(item, 404, '未找到上游服务')
    requireThat(
      'version' in item ? item.version === value.version && item.enabled : value.version === 0,
      409,
      '上游配置已变更或已停用，请刷新后重试',
    )
    return item
  }
  const target = check()
  const line = lineById(db, actor, value.lineId)
  recordAdminAction(
    db,
    actor,
    'check-upstream',
    null,
    target.name + ' · ' + new URL(target.url).host,
  )
  const start = Date.now()
  return resources.inspect(actor, undefined, target.id, async (signal) => {
    const lease = await resources.egress.acquire(storedLine(db, line), { signal })
    try {
      check()
      lineById(db, actor, value.lineId)
      // 只检测已保存地址的目录接口。既不附带任何账号密钥，也不跟随重定向。
      const res = await through(config, lease, target.url + '/models', { timeout: 15000, signal })
      const status = res.statusCode ?? 502
      let count: number | null = null
      if (status === 200) {
        const { data } = await readUpstream(res)
        count = parseUpstreamModels(data)?.length ?? null
      } else res.destroy()
      check()
      return upstreamCheckSchema.parse({ status, count, duration: Date.now() - start })
    } finally {
      lease.release()
    }
  })
}

export function adminModels({ db, config }: Resources, actor: string, input: unknown) {
  z.strictObject({}).parse(input)
  // 只从当前操作者自己的账号提取模型提示，不汇总其他租户的私有目录。
  const own = new Map<string, string[]>()
  for (const row of db.all<{ upstreamId: string; model: string }>(
    `SELECT DISTINCT c.upstreamId,m.value AS model FROM accounts a
    JOIN channels c ON c.id=a.channelId AND c.owner=a.owner JOIN json_each(a.models) m
    WHERE a.owner=? AND c.scope='api' ORDER BY c.upstreamId,m.value`,
    actor,
  )) {
    const models = own.get(row.upstreamId) ?? []
    models.push(row.model)
    own.set(row.upstreamId, models)
  }
  const sources = upstreamOptions(config, db).map((item) => ({
    id: item.id,
    name: item.name,
    host: new URL(item.url).host,
    enabled: !('enabled' in item) || item.enabled,
    ownModels: own.get(item.id) ?? [],
  }))
  const data = adminModelsSchema.parse({ sources, rules: modelRules(db).reverse() })
  recordAdminAction(db, actor, 'models')
  return data
}

function describeRule(row: ModelRule) {
  return row.name + ' → ' + row.target + ' · ' + (row.enabled ? '启用' : '停用')
}

export function changeModel(resources: Resources, actor: string, input: unknown, remove: boolean) {
  const { db, config } = resources
  const value = remove ? removal.parse(input) : modelInput.parse(input)
  const change = db.atomic(() => {
    const previous = 'id' in value ? modelRules(db).find((item) => item.id === value.id) : undefined
    if ('id' in value) {
      requireThat(previous, 404, '未找到模型配置')
      requireThat(previous.version === value.version, 409, '模型配置已变更，请刷新后重新确认')
    }
    const upstreamId = 'upstreamId' in value ? value.upstreamId : previous!.upstreamId
    const name = 'name' in value ? value.name : previous!.name
    const source = upstreamOptions(config, db).find((item) => item.id === upstreamId)
    requireThat(source, 400, '请选择普通 API 上游，套餐使用官方模型目录')
    const rules = modelRules(db, upstreamId)
    const key = previous?.id ?? id()
    if ('target' in value) {
      const { target, enabled } = value
      requireThat(
        !rules.some((r) => r.name === name && r.id !== key),
        409,
        '该上游的对外模型 ID 已存在',
      )
      if (name !== target) {
        requireThat(
          !previous || previous.name !== previous.target,
          409,
          '原名规则不能改为别名，请新建模型映射',
        )
        requireThat(
          !rules.some(
            (r) =>
              r.id !== key && (r.target === name || (r.name === target && r.target !== target)),
          ),
          409,
          '不能使用另一个别名作为上游模型，也不能覆盖已有映射的目标',
        )
        if (!previous) {
          const conflict = db.one(
            `SELECT 1 FROM accounts a JOIN channels c ON c.id=a.channelId AND c.owner=a.owner
          JOIN json_each(a.models) m WHERE c.upstreamId=? AND m.value=? LIMIT 1`,
            upstreamId,
            name,
          )
          requireThat(!conflict, 409, '对外模型 ID 与该上游已有原名冲突，请更换别名')
        }
      } else
        requireThat(
          !previous || previous.name === previous.target,
          409,
          '别名不能改为原名规则，请新建模型配置',
        )
      const next = {
        id: key,
        upstreamId,
        name,
        target,
        enabled,
        version: (previous?.version ?? 0) + 1,
      }
      db.run(
        `INSERT INTO model_rules(id,upstreamId,name,target,enabled,version) VALUES (?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET target=excluded.target,enabled=excluded.enabled,version=excluded.version`,
        key,
        upstreamId,
        name,
        target,
        +enabled,
        next.version,
      )
      recordAdminAction(
        db,
        actor,
        'save-model',
        null,
        source.name +
          ' · ' +
          (previous ? describeRule(previous) + ' → ' : '新增 ') +
          describeRule(next),
      )
    } else {
      db.run('DELETE FROM model_rules WHERE id=?', key)
      recordAdminAction(
        db,
        actor,
        'delete-model',
        null,
        source.name + ' · ' + describeRule(previous!),
      )
    }
    // 只有原来允许、现在失效或改投其他模型的调用需要中止。删除已启用的原名规则仍沿用原目录。
    const before = modelDirectory(rules)
    const after = modelDirectory(modelRules(db, upstreamId))
    const names = new Set<string>()
    for (const model of [name, ...rules.filter((r) => r.target === name).map((r) => r.name)]) {
      const target = before.target(model)
      if (target && target !== after.target(model)) names.add(model)
    }
    return { id: key, upstreamId, names }
  })
  if (change.names.size) resources.stopUpstream(change.upstreamId, change.names)
  return { id: change.id }
}
