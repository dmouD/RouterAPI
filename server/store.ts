import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import {
  createHash,
  randomBytes,
  createCipheriv,
  createDecipheriv,
  timingSafeEqual,
  scrypt,
} from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { requireThat, type Config } from './config.ts'
import { managedUrl, upstreamOptions } from './upstreams.ts'

export const id = () => randomBytes(16).toString('hex')
export const random = () => randomBytes(32).toString('base64url')
export const digest = (value: string) => createHash('sha256').update(value).digest('hex')

function derive(password: string, salt: string) {
  return new Promise<Buffer>((accept, reject) => {
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : accept(key),
    )
  })
}
export async function hashPassword(password: string) {
  const salt = random()
  return salt + '.' + (await derive(password, salt)).toString('hex')
}
export async function verifyPassword(password: string, hash: string | undefined) {
  const [salt, old] = (hash ?? 'blank.').split('.')
  const key = await derive(password, salt)
  return old.length === 128 && timingSafeEqual(key, Buffer.from(old, 'hex'))
}

const schema = `
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (
 id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,password TEXT NOT NULL,admin INTEGER NOT NULL,
 invite TEXT UNIQUE NOT NULL,inviter TEXT REFERENCES users(id), joined INTEGER NOT NULL,activated INTEGER NOT NULL DEFAULT 0,
 totp TEXT,counter INTEGER NOT NULL DEFAULT -1,
 planPolicy TEXT NOT NULL DEFAULT 'pool_pause' CHECK(planPolicy IN ('pool_pause','account_pause','failover')),
 planOrder TEXT NOT NULL DEFAULT 'round_robin' CHECK(planOrder IN ('round_robin','priority','smart','pace','least_used')));
CREATE TABLE IF NOT EXISTS votes(
 owner TEXT NOT NULL REFERENCES users(id),version TEXT NOT NULL,reaction TEXT NOT NULL,PRIMARY KEY(owner,version,reaction));
CREATE TABLE IF NOT EXISTS views(
 owner TEXT PRIMARY KEY REFERENCES users(id),plays INTEGER NOT NULL,latest INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS codes (hash TEXT PRIMARY KEY,creator TEXT NOT NULL,created INTEGER NOT NULL,usedBy TEXT);
CREATE INDEX IF NOT EXISTS codes_created ON codes(created DESC);
CREATE INDEX IF NOT EXISTS codes_used ON codes(usedBy) WHERE usedBy IS NOT NULL;
CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS sessions_owner ON sessions(owner,expires);
CREATE TABLE IF NOT EXISTS admin_audit (
 id INTEGER PRIMARY KEY,actor TEXT NOT NULL REFERENCES users(id),action TEXT NOT NULL,
 target TEXT REFERENCES users(id),time INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS admin_audit_action ON admin_audit(action,id DESC);
CREATE TABLE IF NOT EXISTS admin_notes (
 actor TEXT NOT NULL REFERENCES users(id),target TEXT NOT NULL REFERENCES users(id),
 sealed TEXT NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(actor,target));
CREATE TABLE IF NOT EXISTS admin_grants (
 userId TEXT PRIMARY KEY REFERENCES users(id),actor TEXT NOT NULL REFERENCES users(id),
 permissions TEXT,expires INTEGER,updated INTEGER NOT NULL,version INTEGER NOT NULL,
 CHECK(userId<>actor),CHECK(version>0));
-- 告警只保留规则、匿名汇总和通知状态。地址始终取自仍有权限的订阅者本人。
CREATE TABLE IF NOT EXISTS alert_rules (
 kind TEXT PRIMARY KEY, settings TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS admin_alerts (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL, subject TEXT NOT NULL, opened INTEGER NOT NULL,
 lastSeen INTEGER NOT NULL, hits INTEGER NOT NULL, value REAL NOT NULL, samples INTEGER NOT NULL,
 baseline REAL, threshold INTEGER NOT NULL, acknowledged INTEGER, mutedUntil INTEGER, resolved INTEGER,
 resolution TEXT, missing INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1);
CREATE UNIQUE INDEX IF NOT EXISTS alert_active ON admin_alerts(kind,subject) WHERE resolved IS NULL;
CREATE INDEX IF NOT EXISTS alert_history ON admin_alerts(resolved DESC,opened DESC);
CREATE TABLE IF NOT EXISTS alert_subscriptions (
 userId TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS alert_deliveries (
 alertId TEXT NOT NULL REFERENCES admin_alerts(id) ON DELETE CASCADE,
 userId TEXT NOT NULL REFERENCES alert_subscriptions(userId) ON DELETE CASCADE,
 phase TEXT NOT NULL CHECK(phase IN ('opened','resolved')),
 status TEXT NOT NULL CHECK(status IN ('pending','sending','sent','failed','skipped')),
 nextAt INTEGER NOT NULL, sent INTEGER, PRIMARY KEY(alertId,userId,phase));
CREATE INDEX IF NOT EXISTS alert_outbox ON alert_deliveries(status,nextAt);
CREATE INDEX IF NOT EXISTS alert_recipient ON alert_deliveries(userId,phase,sent DESC);
CREATE TABLE IF NOT EXISTS resource_quotas (
 owner TEXT PRIMARY KEY REFERENCES users(id), accounts INTEGER, profiles INTEGER, lines INTEGER,
 channels INTEGER, keys INTEGER, stackRewards INTEGER NOT NULL DEFAULT 1 CHECK(stackRewards IN (0,1)),
 revision INTEGER NOT NULL CHECK(revision>0),
 CHECK(accounts IS NOT NULL OR stackRewards=1), CHECK(channels BETWEEN 2 AND 64),
 CHECK(accounts BETWEEN 0 AND 1000000), CHECK(profiles BETWEEN 0 AND 1000000),
 CHECK(lines BETWEEN 0 AND 1000000), CHECK(keys BETWEEN 0 AND 1000000));
CREATE TABLE IF NOT EXISTS managed_upstreams (
 id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, url TEXT NOT NULL,
 protocol TEXT NOT NULL CHECK(protocol IN ('responses','chat_completions')),
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),version INTEGER NOT NULL CHECK(version>0));
CREATE TABLE IF NOT EXISTS model_rules (
 id TEXT PRIMARY KEY, upstreamId TEXT NOT NULL, name TEXT NOT NULL, target TEXT NOT NULL,
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),version INTEGER NOT NULL CHECK(version>0),
 UNIQUE(upstreamId,name));
CREATE TABLE IF NOT EXISTS channels (
 owner TEXT NOT NULL REFERENCES users(id),id TEXT NOT NULL,name TEXT NOT NULL,
 scope TEXT NOT NULL CHECK(scope IN ('api','chatgpt')),upstreamId TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 1,priority INTEGER NOT NULL DEFAULT 100,weight INTEGER NOT NULL DEFAULT 1,
 maxConcurrency INTEGER NOT NULL DEFAULT 0,models TEXT NOT NULL DEFAULT '[]',
 accountOrder TEXT NOT NULL DEFAULT 'inherit',errorPolicy TEXT NOT NULL DEFAULT 'inherit',
 PRIMARY KEY(owner,id),UNIQUE(owner,name));
CREATE TABLE IF NOT EXISTS chatgpt_profiles (
 id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id),registration TEXT UNIQUE NOT NULL,
 sealed TEXT NOT NULL,active INTEGER NOT NULL,lockedUntil INTEGER NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX IF NOT EXISTS chatgpt_active ON chatgpt_profiles(owner) WHERE active=1;
CREATE TABLE IF NOT EXISTS lines (
 id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id),name TEXT NOT NULL,host TEXT NOT NULL,port INTEGER NOT NULL,
 note TEXT NOT NULL,sealed TEXT NOT NULL,exitIp TEXT NOT NULL,checkedAt INTEGER NOT NULL,latency INTEGER NOT NULL,
 healthy INTEGER NOT NULL,priority INTEGER NOT NULL,country TEXT NOT NULL DEFAULT '',UNIQUE(owner,name),UNIQUE(owner,id));
CREATE UNIQUE INDEX IF NOT EXISTS chatgpt_owner_profile ON chatgpt_profiles(owner,id);
CREATE TABLE IF NOT EXISTS chatgpt_lines (
 profileId TEXT PRIMARY KEY, owner TEXT NOT NULL, lineId TEXT NOT NULL, exitIp TEXT NOT NULL,
 FOREIGN KEY(owner,profileId) REFERENCES chatgpt_profiles(owner,id) ON DELETE CASCADE,
 FOREIGN KEY(owner,lineId) REFERENCES lines(owner,id));
CREATE INDEX IF NOT EXISTS chatgpt_line_usage ON chatgpt_lines(owner,lineId);
CREATE TABLE IF NOT EXISTS chatgpt_checks (
 profileId TEXT NOT NULL REFERENCES chatgpt_profiles(id) ON DELETE CASCADE, model TEXT NOT NULL,
 checkedAt INTEGER NOT NULL, status INTEGER NOT NULL, duration INTEGER NOT NULL, PRIMARY KEY(profileId,model));
CREATE TABLE IF NOT EXISTS chatgpt_pool (
 profileId TEXT PRIMARY KEY, owner TEXT NOT NULL, membership TEXT NOT NULL, paused INTEGER NOT NULL DEFAULT 0,
 priority INTEGER NOT NULL DEFAULT 0,
 FOREIGN KEY(owner,profileId) REFERENCES chatgpt_profiles(owner,id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS pool_by_owner ON chatgpt_pool(owner,paused);
CREATE TABLE IF NOT EXISTS chatgpt_management (
 profileId TEXT PRIMARY KEY, owner TEXT NOT NULL, slot TEXT UNIQUE NOT NULL, snapshot TEXT NOT NULL,
 checkedAt INTEGER NOT NULL, nextAt INTEGER NOT NULL, failures INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '',
 FOREIGN KEY(owner,profileId) REFERENCES chatgpt_profiles(owner,id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS quota_due ON chatgpt_management(nextAt);
CREATE TABLE IF NOT EXISTS chatgpt_cleanup(slot TEXT PRIMARY KEY,removeAt INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS accounts (
 id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id),name TEXT NOT NULL,lineId TEXT NOT NULL,
 plan TEXT NOT NULL,status TEXT NOT NULL,models TEXT NOT NULL,probeModel TEXT NOT NULL,checkedAt INTEGER NOT NULL,
 reason TEXT NOT NULL DEFAULT '',cooldown INTEGER NOT NULL DEFAULT 0,sealed TEXT NOT NULL,fingerprint TEXT NOT NULL,
 UNIQUE(owner,name), UNIQUE(owner,fingerprint), FOREIGN KEY(owner,lineId) REFERENCES lines(owner,id));
CREATE TABLE IF NOT EXISTS account_notes(
 accountId TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,expires TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rate_samples(
 accountId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,model TEXT NOT NULL,checkedAt INTEGER NOT NULL,
 requests INTEGER,requestsLeft INTEGER,requestsReset TEXT NOT NULL,tokens INTEGER,tokensLeft INTEGER,tokensReset TEXT NOT NULL,
 PRIMARY KEY(accountId,model));
CREATE TABLE IF NOT EXISTS keys (
 id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id),name TEXT NOT NULL,active INTEGER NOT NULL,
 createdAt INTEGER NOT NULL,hint TEXT NOT NULL,hash TEXT UNIQUE NOT NULL,sealed TEXT NOT NULL,
 scope TEXT NOT NULL DEFAULT 'api' CHECK(scope IN ('api','chatgpt')),UNIQUE(owner,name));
CREATE TABLE IF NOT EXISTS usage (
 id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id),keyId TEXT NOT NULL,keyName TEXT NOT NULL,accountName TEXT NOT NULL,
 model TEXT NOT NULL,stream INTEGER NOT NULL,task TEXT NOT NULL,strength TEXT NOT NULL,variant INTEGER NOT NULL,
 time INTEGER NOT NULL,duration INTEGER NOT NULL,input INTEGER NOT NULL,output INTEGER NOT NULL,cached INTEGER NOT NULL,
 status INTEGER NOT NULL,endpoint TEXT NOT NULL,ip TEXT NOT NULL,cost REAL);
CREATE INDEX IF NOT EXISTS by_time ON usage(owner,time DESC);
CREATE INDEX IF NOT EXISTS usage_by_time ON usage(time DESC);
-- 一个网关请求可包含多次账号尝试；短期诊断与长期计量分开保留。
CREATE TABLE IF NOT EXISTS gateway_requests (
 id TEXT PRIMARY KEY, owner TEXT REFERENCES users(id) ON DELETE CASCADE,
 keyPrefix TEXT, scope TEXT, endpoint TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'gateway',
 channelId TEXT, upstreamId TEXT, model TEXT, targetModel TEXT, inFlight INTEGER, upstreamInFlight INTEGER,
 time INTEGER NOT NULL, duration INTEGER NOT NULL, ttft INTEGER, status INTEGER NOT NULL,
 reason TEXT NOT NULL, stream INTEGER NOT NULL DEFAULT 0, metered INTEGER NOT NULL DEFAULT 0,
 input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cached INTEGER NOT NULL DEFAULT 0,
 cacheInput INTEGER NOT NULL DEFAULT 0, steps TEXT NOT NULL DEFAULT '[]');
CREATE INDEX IF NOT EXISTS gateway_time ON gateway_requests(time DESC);
CREATE INDEX IF NOT EXISTS gateway_owner ON gateway_requests(owner,time DESC);
CREATE INDEX IF NOT EXISTS gateway_upstream ON gateway_requests(upstreamId,time DESC);
CREATE TABLE IF NOT EXISTS gateway_attempts (
 requestId TEXT NOT NULL REFERENCES gateway_requests(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
 usageId TEXT UNIQUE, accountPrefix TEXT NOT NULL, upstreamId TEXT NOT NULL, model TEXT NOT NULL, outlet TEXT,
 time INTEGER NOT NULL, duration INTEGER NOT NULL, ttft INTEGER, status INTEGER NOT NULL,
 reason TEXT NOT NULL, stream INTEGER NOT NULL DEFAULT 0, metered INTEGER NOT NULL DEFAULT 0,
 input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cached INTEGER NOT NULL DEFAULT 0,
 cacheInput INTEGER NOT NULL DEFAULT 0, health INTEGER NOT NULL, PRIMARY KEY(requestId,seq));
CREATE INDEX IF NOT EXISTS attempts_time ON gateway_attempts(time DESC);
CREATE INDEX IF NOT EXISTS attempts_upstream ON gateway_attempts(upstreamId,time DESC);
CREATE TABLE IF NOT EXISTS bindings (owner TEXT NOT NULL, response TEXT NOT NULL, accountId TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(owner,response,accountId));
CREATE TABLE IF NOT EXISTS jobs (owner TEXT PRIMARY KEY,keyId TEXT NOT NULL,config TEXT NOT NULL,next INTEGER NOT NULL,error TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS results (id TEXT PRIMARY KEY,owner TEXT NOT NULL,task TEXT NOT NULL,variant INTEGER NOT NULL,
 model TEXT NOT NULL,strength TEXT NOT NULL,time INTEGER NOT NULL,content TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS email_codes (
 id TEXT PRIMARY KEY,email TEXT NOT NULL,purpose TEXT NOT NULL CHECK(purpose IN ('register','reset')),
 codeHash TEXT NOT NULL,expires INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0,
 attempts INTEGER NOT NULL DEFAULT 0,createdAt INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS email_codes_lookup ON email_codes(email,purpose,used,expires);
`

export class Store {
  conn: DatabaseSync
  private secret: Buffer
  constructor(config: Config) {
    const dir = config.directory
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const dbFile = join(dir, 'workspace.db')
    const keyFile = join(dir, 'master.key')
    if (!config.masterKey && !existsSync(keyFile)) {
      requireThat(!existsSync(dbFile), 500, '现有工作空间缺少主密钥，请恢复原密钥')
      writeFileSync(keyFile, random(), { flag: 'wx', mode: 0o600 })
    }
    const encoded = config.masterKey ?? readFileSync(keyFile, 'utf8').trim()
    requireThat(/^[A-Za-z0-9_-]{43}=?$/.test(encoded), 500, '请提供有效的主密钥')
    this.secret = Buffer.from(encoded, 'base64url')
    requireThat(this.secret.length === 32, 500, '主密钥需要为 32 字节的 Base64URL 值')
    if (!existsSync(dbFile)) writeFileSync(dbFile, '', { flag: 'wx', mode: 0o600 })
    chmodSync(dbFile, 0o600)
    this.conn = new DatabaseSync(dbFile)
    this.conn.exec(schema)
    this.atomic(() => {
      if (!this.one("SELECT 1 FROM pragma_table_info('lines') WHERE name='country'"))
        this.run("ALTER TABLE lines ADD COLUMN country TEXT NOT NULL DEFAULT ''")
      if (!this.one("SELECT 1 FROM pragma_table_info('keys') WHERE name='scope'"))
        this.run(
          "ALTER TABLE keys ADD COLUMN scope TEXT NOT NULL DEFAULT 'api' CHECK(scope IN ('api','chatgpt'))",
        )
      // 老实例与新实例共用同一组增量字段。历史用量无法确定出口，保留空值。
      const addColumns = (table: string, fields: Record<string, string>) => {
        const columns = new Set(
          this.all<{ name: string }>('SELECT name FROM pragma_table_info(?)', table).map(
            (c) => c.name,
          ),
        )
        for (const [name, type] of Object.entries(fields))
          if (!columns.has(name)) this.run(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`)
      }
      addColumns('admin_audit', { details: 'TEXT' })
      addColumns('gateway_requests', {
        sessionEvent: 'TEXT',
        accountChanges: 'INTEGER NOT NULL DEFAULT 0',
        channelChanges: 'INTEGER NOT NULL DEFAULT 0',
      })
      addColumns('gateway_attempts', { switchReason: 'TEXT' })
      // 只在旧库升级时认定原始管理员，随后始终按固定的用户 ID 识别。
      this.run(`INSERT OR IGNORE INTO meta(name,value)
        SELECT 'instance-owner',id FROM users WHERE admin=1 ORDER BY rowid LIMIT 1`)
      addColumns('lines', {
        intervalMinutes: 'INTEGER NOT NULL DEFAULT 5',
        previousIp: "TEXT NOT NULL DEFAULT ''",
        changedAt: 'INTEGER NOT NULL DEFAULT 0',
        failures: 'INTEGER NOT NULL DEFAULT 0',
        protocol: "TEXT NOT NULL DEFAULT 'socks5'",
        backend: "TEXT NOT NULL DEFAULT 'auto'",
        summary: "TEXT NOT NULL DEFAULT ''",
      })
      for (const table of ['accounts', 'chatgpt_lines'])
        addColumns(table, {
          backupLineId: 'TEXT REFERENCES lines(id)',
          backupExitIp: 'TEXT',
          policy: "TEXT NOT NULL DEFAULT 'primary' CHECK(policy IN ('primary','auto','backup'))",
        })
      addColumns('usage', {
        lineId: 'TEXT',
        lineDuration: 'INTEGER',
        cacheReported: 'INTEGER',
        channelId: 'TEXT',
        channelName: 'TEXT',
      })
      addColumns('accounts', { channelId: "TEXT NOT NULL DEFAULT 'default-api'" })
      addColumns('channels', {
        protocol:
          "TEXT NOT NULL DEFAULT 'responses' CHECK(protocol IN ('responses','chat_completions','chatgpt'))",
        outletPolicy:
          "TEXT NOT NULL DEFAULT 'inherit' CHECK(outletPolicy IN ('inherit','bound','primary','backup'))",
      })
      // 独立服务可能签发相同响应编号，保留所有来源，不能让新响应覆盖另一服务的旧绑定。
      if (this.one("SELECT 1 FROM pragma_table_info('bindings') WHERE name='accountId' AND pk=0")) {
        this.conn.exec(`
          CREATE TABLE bindings_next (owner TEXT NOT NULL,response TEXT NOT NULL,accountId TEXT NOT NULL,
            time INTEGER NOT NULL,PRIMARY KEY(owner,response,accountId));
          INSERT INTO bindings_next SELECT owner,response,accountId,time FROM bindings;
          DROP TABLE bindings;
          ALTER TABLE bindings_next RENAME TO bindings;
        `)
      }
      addColumns('bindings', { publicModel: 'TEXT', targetModel: 'TEXT' })
      addColumns('chatgpt_pool', { channelId: "TEXT NOT NULL DEFAULT 'default-chatgpt'" })
      this.run(
        "UPDATE channels SET protocol='chatgpt' WHERE scope='chatgpt' AND protocol<>'chatgpt'",
      )
      addColumns('keys', {
        channelIds: 'TEXT',
        models: "TEXT NOT NULL DEFAULT '[]'",
        maxConcurrency: 'INTEGER NOT NULL DEFAULT 0',
      })
      // 升级只为现有凭据授权所属类型的默认渠道。以后新增渠道必须逐把密钥明确授权。
      this.run(`UPDATE keys SET channelIds=CASE scope WHEN 'chatgpt' THEN '["default-chatgpt"]'
        ELSE '["default-api"]' END WHERE channelIds IS NULL`)
      this.run(
        'CREATE INDEX IF NOT EXISTS usage_channels ON usage(owner,channelId) WHERE channelId IS NOT NULL',
      )
      // 历史智商测试只支持普通密钥。保留生成时的来源，删除密钥后仍可对比结果。
      addColumns('results', {
        scope: "TEXT NOT NULL DEFAULT 'api' CHECK(scope IN ('api','chatgpt'))",
      })
      addColumns('users', {
        lastLogin: 'INTEGER',
        planPolicy:
          "TEXT NOT NULL DEFAULT 'pool_pause' CHECK(planPolicy IN ('pool_pause','account_pause','failover'))",
        planOrder:
          "TEXT NOT NULL DEFAULT 'round_robin' CHECK(planOrder IN ('round_robin','priority','smart','pace','least_used'))",
      })
      addColumns('chatgpt_pool', { priority: 'INTEGER NOT NULL DEFAULT 0' })
      this.run(
        'CREATE INDEX IF NOT EXISTS usage_lines ON usage(owner,lineId,status,lineDuration) WHERE lineId IS NOT NULL',
      )
      this.run(
        'CREATE INDEX IF NOT EXISTS due_lines ON lines(checkedAt + intervalMinutes * 60000) WHERE intervalMinutes > 0',
      )
    })
    // 兼容旧版仅允许 round_robin/priority 的 users.planOrder CHECK 约束，安全放宽为 5 种调度策略。
    const usersSql =
      this.one<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'")
        ?.sql ?? ''
    if (!usersSql.includes("'smart'")) {
      this.conn.exec('PRAGMA foreign_keys=OFF')
      try {
        this.atomic(() => {
          this.conn.exec(`
            CREATE TABLE users_next (
              id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,password TEXT NOT NULL,admin INTEGER NOT NULL,
              invite TEXT UNIQUE NOT NULL,inviter TEXT REFERENCES users(id), joined INTEGER NOT NULL,activated INTEGER NOT NULL DEFAULT 0,
              totp TEXT,counter INTEGER NOT NULL DEFAULT -1,lastLogin INTEGER,
              planPolicy TEXT NOT NULL DEFAULT 'pool_pause' CHECK(planPolicy IN ('pool_pause','account_pause','failover')),
              planOrder TEXT NOT NULL DEFAULT 'round_robin' CHECK(planOrder IN ('round_robin','priority','smart','pace','least_used'))
            );
            INSERT INTO users_next(id,email,password,admin,invite,inviter,joined,activated,totp,counter,lastLogin,planPolicy,planOrder)
              SELECT id,email,password,admin,invite,inviter,joined,activated,totp,counter,lastLogin,planPolicy,planOrder FROM users;
            DROP TABLE users;
            ALTER TABLE users_next RENAME TO users;
          `)
        })
      } finally {
        this.conn.exec('PRAGMA foreign_keys=ON')
      }
      requireThat(
        !this.all('PRAGMA foreign_key_check').length,
        500,
        '升级工作空间调度表后外键校验未通过',
      )
    }
    this.conn.exec(`
      CREATE INDEX IF NOT EXISTS users_joined ON users(joined DESC,id DESC);
      CREATE INDEX IF NOT EXISTS users_inviter ON users(inviter) WHERE inviter IS NOT NULL;
    `)
    const tag = this.one<{ value: string }>('SELECT value FROM meta WHERE name=?', 'check')
    if (!tag) this.run('INSERT INTO meta VALUES (?,?)', 'check', this.seal('meta', 'routerapi'))
    else {
      try {
        this.open('meta', tag.value)
      } catch {
        this.close()
        throw Error('无法解密当前工作空间，请使用原主密钥')
      }
    }
    // 防止配置错误使一批既有的上游凭据被发送至不同的服务。
    const saved = this.one<{ value: string }>('SELECT value FROM meta WHERE name=?', 'upstream')
    if (
      saved &&
      saved.value !== config.upstream &&
      this.one(`SELECT 1 FROM accounts a
        LEFT JOIN channels c ON c.owner=a.owner AND c.id=a.channelId
        WHERE c.upstreamId='default' OR c.id IS NULL LIMIT 1`)
    ) {
      this.close()
      throw Error('现有凭据与上游地址绑定，请使用原入口或单独的数据目录')
    }
    try {
      this.atomic(() => {
        const targets = upstreamOptions(config, this)
        for (const target of targets) {
          if ('protocol' in target) {
            requireThat(
              managedUrl(target.url) === target.url,
              500,
              '后台上游地址异常，请核对数据目录',
            )
          }
        }
        for (const { upstreamId } of this.all<{ upstreamId: string }>(
          `SELECT upstreamId FROM channels WHERE scope='api' AND upstreamId<>'default'
           UNION SELECT upstreamId FROM model_rules`,
        )) {
          const target = targets.find((t) => t.id === upstreamId)
          const saved = this.one<{ value: string }>(
            'SELECT value FROM meta WHERE name=?',
            upstreamId === 'default' ? 'upstream' : 'upstream:' + upstreamId,
          )
          requireThat(
            target && saved?.value === target.url,
            500,
            '已配置渠道或模型的上游地址已移除或更改，请恢复原配置，清理关联账号、渠道和模型后再更换入口',
          )
        }
        for (const { id, url } of targets) {
          this.run(
            'INSERT OR REPLACE INTO meta VALUES (?,?)',
            id === 'default' ? 'upstream' : 'upstream:' + id,
            url,
          )
        }
        this.defaultChannels()
      })
    } catch (error) {
      this.close()
      throw error
    }
  }
  defaultChannels(owner?: string) {
    for (const [scope, name, upstream] of [
      ['api', '默认 API Key', 'default'],
      ['chatgpt', '默认 ChatGPT 套餐', 'chatgpt'],
    ]) {
      this.run(
        `INSERT OR IGNORE INTO channels(owner,id,name,scope,upstreamId,protocol,accountOrder)
        SELECT id,?,?,?,?,?,? FROM users WHERE ? IS NULL OR id=?`,
        'default-' + scope,
        name,
        scope,
        upstream,
        scope === 'api' ? 'responses' : 'chatgpt',
        owner && scope === 'api' ? 'round_robin' : 'inherit',
        owner ?? null,
        owner ?? null,
      )
    }
  }
  one<T>(sql: string, ...args: SQLInputValue[]): T | undefined {
    return this.conn.prepare(sql).get(...args) as T | undefined
  }
  all<T>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.conn.prepare(sql).all(...args) as T[]
  }
  lastWriteFailure?: number
  private noteWriteFailure(error: unknown) {
    // 约束冲突属于业务校验。只记录存储故障的发生时间，不保留 SQL、参数或错误正文。
    if (
      error instanceof Error &&
      'errcode' in error &&
      typeof error.errcode === 'number' &&
      [5, 6, 7, 8, 10, 11, 13, 14, 15, 26].includes(error.errcode & 255)
    )
      this.lastWriteFailure = Date.now()
  }
  run(sql: string, ...args: SQLInputValue[]) {
    try {
      return this.conn.prepare(sql).run(...args).changes
    } catch (error) {
      this.noteWriteFailure(error)
      throw error
    }
  }
  atomic<T>(work: () => T) {
    let began = false
    try {
      this.conn.exec('BEGIN IMMEDIATE')
      began = true
      const result = work()
      this.conn.exec('COMMIT')
      return result
    } catch (error) {
      this.noteWriteFailure(error)
      if (began) {
        try {
          this.conn.exec('ROLLBACK')
        } catch {
          // SQLITE_FULL 等存储故障可能已自动回滚，向调用者保留最初的错误。
        }
      }
      throw error
    }
  }
  seal(context: string, raw: string) {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.secret, nonce)
    cipher.setAAD(Buffer.from(context))
    const data = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()])
    return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64url')
  }
  open(context: string, sealed: string) {
    const data = Buffer.from(sealed, 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', this.secret, data.subarray(0, 12))
    decipher.setAAD(Buffer.from(context))
    decipher.setAuthTag(data.subarray(12, 28))
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8')
  }
  close() {
    this.conn.close()
  }
}
