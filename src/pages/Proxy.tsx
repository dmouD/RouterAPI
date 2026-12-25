import * as z from 'zod/mini'
import { useState, useRef } from 'react'
import { Link } from 'react-router'
import {
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  Globe,
  ClipboardPaste,
  Plus,
  LockKeyhole,
  Network,
  ShieldCheck,
} from 'lucide-react'
import { LineMonitor } from '../components/LineMonitor'
import { PageTitle } from '../components/ui'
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
      <div className="panel-head">
        <h2>
          <Plus />
          {w.lines.length ? '添加专属 ISP' : '配置你的第一个专属 ISP'}
        </h2>
        <span className="badge">SOCKS5H · 远端 DNS</span>
      </div>
      <div className="stack padded">
        <div className="grid-2">
          <div className="stack-sm">
            <label className="field" data-tour="line">
              ISP 名称
              <input
                id="isp-name"
                value={name}
                maxLength={64}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </label>
            <div className="row wrap name-presets">
              <small>快捷后缀</small>
              {['Plus主力', 'Pro专线'].map((s) => (
                <button
                  type="button"
                  key={s}
                  className="chip"
                  onClick={() => setName((name.split(' · ')[0] + ' · ' + s).slice(0, 64))}
                >
                  {s}
                </button>
              ))}
            </div>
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
        </div>
        <div className="quick-parse stack-sm">
          <label htmlFor="quick" className="row">
            <ClipboardPaste />
            快速解析导入
          </label>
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
          <small>支持 SOCKS5 / SOCKS5H 地址或 HOST:PORT:USERNAME:PASSWORD。</small>
        </div>
        <div className="grid-2 line-address">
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
              placeholder="粘贴主机或 host:port 自动拆分"
            />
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
      </div>
      <div className="panel-foot stack" data-tour="check">
        <p>
          检测通过后即可保存，首条线路自动设为默认。后续每 5
          分钟检测一次，可调整或关闭。检测不会调用模型。
        </p>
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
        <div className="grid-2">
          <button
            type="button"
            className={checked ? 'btn' : 'btn primary'}
            disabled={!!busy || !address.host.trim() || !!quick.trim()}
            aria-busy={busy === 'check'}
            onClick={check}
          >
            <Network />
            {busy === 'check' ? '正在检测…' : '检测连接与出口'}
          </button>
          <button
            className={checked ? 'btn primary' : 'btn'}
            aria-busy={busy === 'save'}
            disabled={!!busy || !checked || !name.trim()}
          >
            {busy === 'save' ? '正在保存…' : '保存专属 ISP 配置'}
            <ArrowRight />
          </button>
        </div>
      </div>
    </form>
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
        description={`已配置 ${w.lines.length} / 10 条专属出口。默认线路仅在新增账号时预选，已有绑定保持不变。`}
      >
        <span className="badge">
          <LockKeyhole />
          服务端加密存储
        </span>
      </PageTitle>
      <LineMonitor />
      <div className="two-col line-setup">
        <LineForm key={w.lines.length} />
        <div className="stack">
          <section className="panel line-demo stack">
            <div className="row">
              <div className="symbol">
                <Globe />
              </div>
              <h2>线路配置示例</h2>
            </div>
            <p>填写你有权使用的 SOCKS5 线路，导入后请核对主机和端口。</p>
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
            <Link className="text-link" to={w.lines.length ? '/accounts' : '/guide'}>
              {w.lines.length ? '前往我的号池' : '查看接入指南'}
              <ArrowRight />
            </Link>
          </section>
          <section className="panel line-rules stack">
            <h3 className="row">
              <ShieldCheck />
              线路规则
            </h3>
            <p>
              <Check />
              支持公网 IPv4 或管理员许可的指定地址。
            </p>
            <p>
              <Check />
              代理端解析 DNS。凭据加密保存，浏览器不保留副本。
            </p>
            <p>
              <Check />
              只有开启自动切换后，主线路故障时新请求才走备用线路。不会直连、借用他人线路或重发已送出的请求。
            </p>
          </section>
          <div className="warning">
            <strong>请使用可信代理</strong>
            API Key 和已绑定 ISP 的 ChatGPT 账号通过对应线路调用模型。ChatGPT
            的授权码兑换、续期和撤销也使用绑定线路。未绑定的个人连接从本机直连 OpenAI。
            浏览器代理需手动设置；已绑定 ISP 的账号在服务端执行主授权、推理与 Codex
            额度同步时均走对应 ISP 出口，不会回退直连。
          </div>
        </div>
      </div>
    </>
  )
}
