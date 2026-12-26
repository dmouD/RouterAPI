import { chmodSync, mkdtempSync, rmSync, writeFileSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localCodex, type CodexClient } from '../../server/chatgpt/codex.ts'
import { id } from '../../server/store.ts'

describe.skipIf(process.platform === 'win32')('Codex 本机 stdio 适配器', () => {
  let dir: string
  let client: CodexClient | undefined
  let slot: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'routerapi-stdio-test-'))
    slot = id()
    vi.stubEnv('PATH', dir)
    vi.stubEnv('OPENAI_API_KEY', 'do-not-inherit')
    vi.stubEnv('ROUTER_MASTER_KEY', 'do-not-inherit')
    vi.stubEnv('CODEX_HOME', 'do-not-inherit')
  })
  afterEach(async () => {
    await client?.close()
    client = undefined
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })
  function cli(body: string) {
    writeFileSync(join(dir, 'codex'), '#!' + process.execPath + '\n' + body, { mode: 0o700 })
  }
  it('只用隔离的环境和 stdio，处理多行及先于监听到达的通知，不泄漏 RPC 错误', async () => {
    cli(String.raw`
      if(process.env.OPENAI_API_KEY||process.env.ROUTER_MASTER_KEY||
        process.env.CODEX_HOME!==process.cwd()||process.env.HOME!==process.cwd()||
        process.argv[2]!=='app-server'||!process.argv.includes('stdio://'))process.exit(3)
      const readline=require('node:readline')
      let ready=false
      readline.createInterface({input:process.stdin}).on('line',line=>{
        const {id,method,params}=JSON.parse(line)
        if(method==='initialize'){
          if(params.clientInfo.name!=='routerapi')process.exit(4)
          console.log(JSON.stringify({id,result:{}}))
          return
        }
        if(method==='initialized'){ready=true;return}
        if(!ready)process.exit(5)
        if(method==='account/login/start'){
          console.log(JSON.stringify({id,result:{type:'chatgpt',loginId:'fixture'}}))
          console.log(JSON.stringify({method:'account/login/completed',params:{loginId:'wrong',success:false}}))
          console.log(JSON.stringify({method:'account/login/completed',params:{loginId:'fixture',success:true}}))
        }else if(method==='account/read'){
          const json=JSON.stringify({id,result:{account:{type:'chatgpt',email:'example@example.org'}}})
          process.stdout.write(json.slice(0,8))
          setTimeout(()=>console.log(json.slice(8)),5)
        }else if(method==='account/logout'){
          process.exit(1)
        }else console.log(JSON.stringify({id,error:{code:-1,message:'private-error'}}))
      })
    `)
    const provider = localCodex(dir)
    const path = join(dir, 'codex-sessions', slot)
    client = await provider.open(slot, true)
    expect(statSync(path).mode & 0o777).toBe(0o700)
    await client.call('account/login/start', { type: 'chatgpt' })
    expect(await client.completed('fixture', AbortSignal.timeout(1000))).toBe(true)
    expect(await client.call('account/read', { refreshToken: false })).toMatchObject({
      account: { type: 'chatgpt' },
    })
    await expect(client.call('account/rateLimits/read')).rejects.toMatchObject({
      status: 502,
      diagnostic: 'codex_rpc:account/rateLimits/read:-1',
      message: expect.not.stringContaining('private-error'),
    })
    await expect(client.call('account/logout')).rejects.toMatchObject({
      status: 502,
      diagnostic: 'codex_exited:code_1:account/logout',
    })
    await client.close()
    client = await provider.open(slot, false)
    const abort = new AbortController()
    const attempt = client.completed('fixture', abort.signal)
    abort.abort()
    expect(await attempt).toBe(false)
    await client.close()
    await provider.clear(slot)
    expect(existsSync(path)).toBe(false)
  })
  it('缺少 CLI、错误输出和权限过宽时拒绝继续，无法选择其他目录', async () => {
    const provider = localCodex(dir)
    await expect(provider.open(slot, true)).rejects.toMatchObject({
      status: 503,
      diagnostic: 'codex_spawn:ENOENT:initialize',
    })
    cli("console.log('malformed private-output')")
    await expect(provider.open(slot, false)).rejects.toMatchObject({
      status: 502,
      diagnostic: 'codex_bad_frame:initialize',
    })
    chmodSync(join(dir, 'codex-sessions', slot), 0o755)
    await expect(provider.open(slot, false)).rejects.toMatchObject({
      status: 503,
      diagnostic: 'codex_dir_mode',
    })
    await expect(provider.clear('..')).rejects.toThrow()
    expect(existsSync(dir)).toBe(true)
  })
})
