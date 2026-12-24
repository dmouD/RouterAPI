import * as z from 'zod/mini'
import { useState, useRef } from 'react'
import { Link } from 'react-router'
import {
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  Globe,
  Info,
  LockKeyhole,
  Network,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { Confirm, PageTitle, type Confirmation } from '../components/ui'
import { useWorkspace } from '../components/Workspace'
import { message, post, submit } from '../lib/api'
import { parseLine, validAddress } from '../lib/line'
import '../styles/resources.css'

const exitInfo = z.object({
  ticket: z.string(),
  exitIp: z.string(),
  country: z.optional(z.string()),
  latency: z.number(),
  checkedAt: z.number(),
})
const emptyAddress = { host: '', port: '1080', username: '', password: '' }

function LineForm() {
  const { workspace: w, refresh, notify } = useWorkspace()
  const [name, setName] = useState(`ISP-${w.lines.length + 1}`)
  const [note, setNote] = useState('')
  const [quick, setQuick] = useState('')
  const [address, setAddress] = useState(emptyAddress)
  const [checked, setChecked] = useState<z.infer<typeof exitInfo>>()
  const [busy, setBusy] = useState<'check' | 'save'>()
  const revision = useRef(0)
  function invalidate() {
    revision.current++
    setChecked(undefined)
  }
  const [error, setError] = useState('')
  const [reveal, setReveal] = useState(false)
  const patch = (fields: Partial<typeof address>) => {
    setAddress((prev) => ({ ...prev, ...fields }))
    invalidate()
    setError('')
  }
  function parse(raw: string) {
    const result = parseLine(raw)
    if (!result) {
      setError('地址格式不正确，请填写 SOCKS5 地址或 host:port。')
      return
    }
    patch(result)
    setQuick('')
    notify('已解析，请核对后检测出口')
  }
  async function check() {
    if (!validAddress(address.host.trim(), address.port)) {
      setError('请检查主机和端口，端口须为 1 至 65535 的整数。')
      return
    }
    setError('')
    if (busy) return
    invalidate()
    const mark = revision.current
    setBusy('check')
    try {
      const data = await post(
        'lines/check',
        { ...address, host: address.host.trim(), port: Number(address.port) },
        exitInfo,
      )
      if (mark === revision.current) setChecked(data)
    } catch (e) {
      if (mark === revision.current) setError(message(e))
    } finally {
      setBusy(undefined)
    }
  }
  async function save() {
    if (!checked || busy || !name.trim()) return
    setBusy('save')
    setError('')
    try {
      await submit('lines/create', { name: name.trim(), note: note.trim(), ticket: checked.ticket })
      setAddress(emptyAddress)
      invalidate()
      await refresh(true)
      notify('已保存线路，可前往我的号池添加账号')
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(undefined)
    }
  }
  if (w.lines.length >= 10)
    return <div className="note">已达到 10 条线路上限。如需添加，请先移除未绑定的线路。</div>
  return (
    <form
      className="panel line-form"
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
      autoComplete="off"
    >
      <div>
        <h2>{w.lines.length ? '添加专属 ISP' : '配置你的第一个专属 ISP'}</h2>
        <p>请先检测连接与出口，确认通过后再保存。首条线路自动设为默认。</p>
      </div>
      <label className="field" data-tour="line">
        ISP 名称
        <input value={name} maxLength={64} onChange={(e) => setName(e.target.value)} required />
      </label>
      <div className="row wrap">
        {['Plus主力', 'Pro专线'].map((s) => (
          <button
            type="button"
            key={s}
            className="chip"
            onClick={() => setName((name.split(' · ')[0] + ' · ' + s).slice(0, 64))}
          >
            · {s}
          </button>
        ))}
      </div>
      <label className="field">
        备注（可选）
        <input
          placeholder="地区、运营商或用途，请勿填写密码"
          maxLength={120}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <div className="quick-parse stack-sm">
        <div className="row between wrap">
          <label htmlFor="quick">快速解析导入</label>
        </div>
        <div className="row">
          <input
            type={reveal ? 'text' : 'password'}
            autoComplete="new-password"
            value={quick}
            id="quick"
            placeholder="socks5://isp.example.com:1080 或 host:port"
            onChange={(e) => {
              setQuick(e.target.value)
              invalidate()
            }}
          />
          <button
            type="button"
            className="btn"
            disabled={!quick.trim()}
            onClick={() => parse(quick)}
          >
            解析填入
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={reveal ? '隐藏认证信息' : '显示认证信息'}
            onClick={() => setReveal(!reveal)}
          >
            {reveal ? <EyeOff /> : <Eye />}
          </button>
        </div>
        <small>
          仅支持 SOCKS5 / SOCKS5H 代理 URL 或 HOST:PORT:USERNAME:PASSWORD。解析后请核对主机和端口。
        </small>
      </div>
      <div className="grid-2">
        <label className="field">
          代理协议
          <select disabled>
            <option>SOCKS5 (SOCKS5H)</option>
          </select>
        </label>
        <label className="field">
          端口
          <input
            value={address.port}
            inputMode="numeric"
            onChange={(e) => patch({ port: e.target.value })}
          />
        </label>
      </div>
      <span className="protocol">SOCKS5H · 远端 DNS 防泄漏</span>
      <label className="field">
        代理公网地址
        <input
          value={address.host}
          maxLength={253}
          onChange={(e) => {
            const raw = e.target.value
            const parsed = raw.includes(':') && parseLine(raw)
            patch(parsed || { host: raw })
          }}
          placeholder="isp.example.com 或公网 IP（粘贴 host:port 将自动拆分端口）"
        />
      </label>
      <div className="grid-2">
        <label className="field">
          认证用户名（可选）
          <input
            autoComplete="off"
            placeholder="无认证可留空"
            value={address.username}
            onChange={(e) => patch({ username: e.target.value })}
          />
        </label>
        <label className="field">
          认证密码（可选）
          <input
            type={reveal ? 'text' : 'password'}
            autoComplete="new-password"
            placeholder="无认证可留空"
            value={address.password}
            onChange={(e) => patch({ password: e.target.value })}
          />
        </label>
      </div>
      <div className="stack" data-tour="check">
        {error && (
          <div role="alert" className="warning">
            {error}
          </div>
        )}
        {checked && (
          <span className="accent" role="status">
            检测通过 · 出口 {checked.exitIp}
            {checked.country && ' ' + checked.country} · {checked.latency} ms · 请在 5 分钟内保存
          </span>
        )}
        <button
          type="button"
          className="btn"
          disabled={!!busy || !address.host.trim() || !!quick.trim()}
          aria-busy={busy === 'check'}
          onClick={check}
        >
          <Network />
          {busy === 'check' ? '正在检测…' : '检测连接与出口'}
        </button>
        <button
          className="btn primary"
          aria-busy={busy === 'save'}
          disabled={!!busy || !checked || !name.trim()}
        >
          {busy === 'save' ? '正在保存…' : '保存专属 ISP 配置'}
          <ArrowRight />
        </button>
      </div>
    </form>
  )
}

function LineList() {
  const { workspace: w, perform, notify } = useWorkspace()
  const [testing, setTesting] = useState('')
  const [pending, setPending] = useState<Confirmation | null>(null)
  if (!w.lines.length) return null
  return (
    <div className="panel line-list">
      <div className="panel-head">
        <h2>专属 ISP 出口</h2>
        <Link className="btn small primary" to="/accounts">
          添加账号
          <ArrowRight />
        </Link>
      </div>
      {w.lines.map((l, i) => {
        const used = !!l.planBindings || w.accounts.some((a) => a.lineId === l.id)
        return (
          <div className="resource-row" key={l.id}>
            <div>
              <div className="row wrap">
                <b>{l.name}</b>
                {!i && <span className="badge green">默认</span>}
              </div>
              <small>
                {l.healthy
                  ? '出口 ' +
                    l.exitIp +
                    (l.country ? ' ' + l.country : '') +
                    ' · ' +
                    l.latency +
                    ' ms'
                  : '线路不可用'}{' '}
                · {new Date(l.checkedAt).toLocaleString('zh-CN')}
              </small>
              <small>
                {l.host}:{l.port} · {used ? '正在使用' : '未绑定'} {l.note}
              </small>
            </div>
            <div className="row wrap">
              <button
                className="btn small"
                disabled={!!testing}
                onClick={async () => {
                  setTesting(l.id)
                  await perform('lines/recheck', { id: l.id }, '已更新出口检测结果')
                  setTesting('')
                }}
              >
                {testing === l.id ? '检测中…' : '重新检测'}
              </button>
              {i !== 0 && (
                <button
                  className="btn small"
                  onClick={() => void perform('lines/default', { id: l.id }, '已设为默认线路')}
                >
                  设为默认
                </button>
              )}
              <button
                className="icon-button"
                aria-label={'删除线路 ' + l.name}
                onClick={() => {
                  if (used) {
                    notify('该线路仍有关联账号，请先移除或重新绑定账号。', true)
                    return
                  }
                  setPending({
                    title: '删除线路',
                    description: `确认删除「${l.name}」？此操作无法撤销。`,
                    confirm: '删除',
                    action: () => void perform('lines/delete', { id: l.id }, '已删除线路'),
                  })
                }}
              >
                <Trash2 />
              </button>
            </div>
          </div>
        )
      })}
      <Confirm value={pending} close={() => setPending(null)} />
    </div>
  )
}

export function ProxyPage() {
  const { workspace: w } = useWorkspace()
  return (
    <>
      <PageTitle
        icon={Network}
        eyebrow="DEDICATED EGRESS"
        title="我的 ISP"
        description={`已配置 ${w.lines.length} / 10 条专属出口。默认线路只用于新增账号时的预选，不改变已有绑定。`}
      >
        <span className="badge">
          <LockKeyhole />
          服务端加密存储
        </span>
      </PageTitle>
      <div className="two-col">
        <div className="stack">
          <LineList />
          <LineForm key={w.lines.length} />
        </div>
        <div className="stack">
          <section className="panel line-rules stack-sm">
            <div className="row">
              <div className="symbol">
                <ShieldCheck />
              </div>
              <div>
                <h3>严格的专属网络边界</h3>
                <small>按用户隔离 · 不跨用户回退</small>
              </div>
            </div>
            <p>
              该 ISP
              仅服务于你一个人的私人池。当代理故障时系统将直接阻断保护，绝不借用其他用户代理，也绝不裸连直连。
            </p>
            <p>
              <Check />
              支持公网 IPv4 或管理员许可的指定地址
            </p>
            <p>
              <Check />
              代理凭据加密保存，浏览器不保留副本
            </p>
            <p>
              <Check />
              固定使用 SOCKS5H 协议，由代理端解析 DNS
            </p>
          </section>
          <div className="warning">
            <strong>请使用可信代理</strong>
            出口检测和 API Key 调用经绑定的代理完成。个人 ChatGPT
            授权时请手动设置浏览器代理，本机对话直连 OpenAI。
          </div>
          <section className="panel line-demo stack">
            <div className="row">
              <div className="symbol">
                <Globe />
              </div>
              <h2>专属 ISP 配置示例</h2>
            </div>
            <p>请使用你有权使用的 SOCKS5 线路。下方为格式示例，需替换成实际地址。</p>
            <div className="grid-2">
              {[
                ['示例主机', 'isp.example.com'],
                ['线路类型', '独立出口'],
                ['接入协议', 'SOCKS5H'],
                ['示例端口', '1080'],
              ].map(([name, value]) => (
                <div key={name}>
                  <small>{name}</small>
                  <b>{value}</b>
                </div>
              ))}
            </div>
            <div className="note">
              <Info />
              在快速解析区域填入代理
              URL，点击「解析填入」，通过检测后保存。之后前往「我的号池」继续。
            </div>
            <Link className="btn primary" to={w.lines.length ? '/accounts' : '/guide'}>
              {w.lines.length ? '前往我的号池' : '查看接入指南'}
              <ArrowRight />
            </Link>
          </section>
        </div>
      </div>
    </>
  )
}
