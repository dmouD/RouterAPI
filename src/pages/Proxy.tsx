import * as z from 'zod/mini'
import { useState, useRef } from 'react'
import { Link } from 'react-router'
import { ArrowRight, ChevronRight, Eye, EyeOff, Plus, LockKeyhole, Network } from 'lucide-react'
import { LineMonitor } from '../components/LineMonitor'
import { Modal, PageTitle, Refresh, Select } from '../components/ui'
import { useWorkspace } from '../components/Workspace'
import { message, post, submit } from '../lib/api'
import { resourceFull } from '../lib/quota-form'
import {
  formatServerPorts,
  normalizePinSha256,
  parseAlpn,
  parseProxyUri,
  protocolLabels,
  trojanTransports,
  validAddress,
  vlessTransports,
  xhttpModes,
  type ProxyBackend,
  type ProxyProtocol,
  type ProxySecurity,
  type TrojanTransport,
  type VlessTransport,
  type XhttpMode,
} from '../lib/line'
import '../styles/resources.css'
import '../styles/proxy.css'

const exitInfo = z.object({
  ticket: z.string(),
  exitIp: z.string(),
  country: z.optional(z.string()),
  latency: z.number(),
  checkedAt: z.number(),
})

type FormState = {
  protocol: ProxyProtocol
  backend: ProxyBackend
  host: string
  port: string
  username: string
  password: string
  uuid: string
  flow: string
  encryption: string
  security: ProxySecurity
  transport: VlessTransport
  path: string
  transportHost: string
  serviceName: string
  xhttpMode: XhttpMode
  sni: string
  fp: string
  alpn: string
  pinSHA256: string
  ech: string
  insecure: boolean
  publicKey: string
  shortId: string
  serverPorts: string
  hopInterval: string
  obfs: '' | 'salamander'
  obfsPassword: string
  upMbps: string
  downMbps: string
  idleSessionCheckInterval: string
  idleSessionTimeout: string
  minIdleSession: string
}

const emptyForm: FormState = {
  protocol: 'socks5',
  backend: 'auto',
  host: '',
  port: '1080',
  username: '',
  password: '',
  uuid: '',
  flow: '',
  encryption: 'none',
  security: 'tls',
  transport: 'tcp',
  path: '',
  transportHost: '',
  serviceName: '',
  xhttpMode: 'auto',
  sni: '',
  fp: '',
  alpn: '',
  pinSHA256: '',
  ech: '',
  insecure: false,
  publicKey: '',
  shortId: '',
  serverPorts: '',
  hopInterval: '',
  obfs: '',
  obfsPassword: '',
  upMbps: '',
  downMbps: '',
  idleSessionCheckInterval: '',
  idleSessionTimeout: '',
  minIdleSession: '',
}

const extendedProtocols = ['hysteria2', 'vless', 'trojan', 'anytls'] as const
type ExtendedProtocol = (typeof extendedProtocols)[number]
type AddMode = 'direct' | 'local' | 'external'
const addModes: readonly AddMode[] = ['direct', 'local', 'external']

const defaultPorts: Record<ProxyProtocol, string> = {
  socks5: '1080',
  hysteria2: '443',
  vless: '443',
  trojan: '443',
  anytls: '443',
}

function initialFormForMode(mode: AddMode): FormState {
  if (mode === 'direct') return { ...emptyForm }
  return {
    ...emptyForm,
    protocol: 'hysteria2',
    backend: mode === 'local' ? 'local' : 'external',
    port: defaultPorts.hysteria2,
  }
}

function buildPayload(form: FormState): { payload?: object; error?: string } {
  const host = form.host.trim()
  const port = form.port.trim()
  if (!validAddress(host, port)) {
    return { error: '请检查主机和端口，端口须为 1 至 65535 的整数。' }
  }
  const portNum = Number(port)
  if (form.protocol === 'socks5') {
    if (Boolean(form.username) !== Boolean(form.password)) {
      return { error: 'SOCKS5 用户名和密码须同时提供或同时留空。' }
    }
    return {
      payload: {
        protocol: 'socks5',
        host,
        port: portNum,
        username: form.username,
        password: form.password,
      },
    }
  }

  const tls: Record<string, unknown> = {}
  if (form.sni.trim()) tls.sni = form.sni.trim()
  if (form.fp.trim()) tls.fp = form.fp.trim()
  const alpn = parseAlpn(form.alpn)
  if (alpn) tls.alpn = alpn
  if (form.insecure) tls.insecure = true
  if (form.pinSHA256.trim()) {
    const normalized = normalizePinSha256(form.pinSHA256)
    if (!normalized) return { error: 'pinSHA256 格式无效，请填写 64 位十六进制或 Base64 SHA-256。' }
    tls.pinSHA256 = normalized
  }
  if (form.ech.trim()) tls.ech = form.ech.trim()

  if (form.protocol === 'hysteria2') {
    if (!form.password) return { error: '请填写 Hysteria2 认证密码。' }
    let serverPorts: string | undefined
    if (form.serverPorts.trim()) {
      const formatted = formatServerPorts(form.serverPorts)
      if (!formatted) return { error: '端口跳跃格式无效，示例：20000-30000 或 123,5000-6000。' }
      serverPorts = formatted
    }
    if (form.obfs === 'salamander' && !form.obfsPassword) {
      return { error: '启用 salamander 混淆时必须填写混淆密码。' }
    }
    const payload: Record<string, unknown> = {
      protocol: 'hysteria2',
      backend: form.backend,
      host,
      port: portNum,
      password: form.password,
      tls,
    }
    if (serverPorts) payload.serverPorts = serverPorts
    if (form.hopInterval.trim()) payload.hopInterval = form.hopInterval.trim()
    if (form.obfs === 'salamander') {
      payload.obfs = 'salamander'
      payload.obfsPassword = form.obfsPassword
    }
    if (form.upMbps.trim()) payload.upMbps = Number(form.upMbps.trim())
    if (form.downMbps.trim()) payload.downMbps = Number(form.downMbps.trim())
    return { payload }
  }

  if (form.protocol === 'vless') {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(form.uuid.trim())) {
      return { error: '请填写合法的 VLESS UUID。' }
    }
    if (form.security === 'reality' && !form.publicKey.trim()) {
      return { error: 'REALITY 模式必须填写 publicKey（pbk）。' }
    }
    const payload: Record<string, unknown> = {
      protocol: 'vless',
      backend: form.backend,
      host,
      port: portNum,
      uuid: form.uuid.trim(),
      encryption: form.encryption.trim() || 'none',
      security: form.security,
      transport: form.transport,
    }
    if (form.flow.trim()) payload.flow = form.flow.trim()
    if (form.path.trim()) payload.path = form.path.trim()
    if (form.transportHost.trim()) payload.transportHost = form.transportHost.trim()
    if (form.serviceName.trim()) payload.serviceName = form.serviceName.trim()
    if (form.transport === 'xhttp' && form.xhttpMode) payload.xhttpMode = form.xhttpMode
    if (form.security !== 'none') payload.tls = tls
    if (form.security === 'reality') {
      payload.reality = {
        publicKey: form.publicKey.trim(),
        shortId: form.shortId.trim(),
      }
    }
    return { payload }
  }

  if (form.protocol === 'trojan') {
    if (!form.password) return { error: '请填写 Trojan 密码。' }
    const security: 'tls' | 'reality' = form.security === 'reality' ? 'reality' : 'tls'
    if (security === 'reality' && !form.publicKey.trim()) {
      return { error: 'REALITY 模式必须填写 publicKey（pbk）。' }
    }
    const transport: TrojanTransport = (trojanTransports as readonly string[]).includes(
      form.transport,
    )
      ? (form.transport as TrojanTransport)
      : 'tcp'
    const payload: Record<string, unknown> = {
      protocol: 'trojan',
      backend: form.backend,
      host,
      port: portNum,
      password: form.password,
      security,
      transport,
      tls,
    }
    if (form.path.trim()) payload.path = form.path.trim()
    if (form.transportHost.trim()) payload.transportHost = form.transportHost.trim()
    if (form.serviceName.trim()) payload.serviceName = form.serviceName.trim()
    if (security === 'reality') {
      payload.reality = {
        publicKey: form.publicKey.trim(),
        shortId: form.shortId.trim(),
      }
    }
    return { payload }
  }

  if (!form.password) return { error: '请填写 AnyTLS 密码。' }
  const payload: Record<string, unknown> = {
    protocol: 'anytls',
    backend: form.backend,
    host,
    port: portNum,
    password: form.password,
    tls,
  }
  if (form.idleSessionCheckInterval.trim())
    payload.idleSessionCheckInterval = form.idleSessionCheckInterval.trim()
  if (form.idleSessionTimeout.trim()) payload.idleSessionTimeout = form.idleSessionTimeout.trim()
  if (form.minIdleSession.trim() !== '') payload.minIdleSession = Number(form.minIdleSession.trim())
  return { payload }
}

function LineForm({
  initialMode = 'direct',
  onSaved,
}: {
  initialMode?: AddMode
  onSaved?: () => void
}) {
  const { workspace: w, session, refresh, notify } = useWorkspace()
  const caps = session.proxy
  const allowInsecure = Boolean(caps?.allowInsecure)
  const localAvailable = Boolean(caps?.backends.includes('local'))
  const externalAvailable = Boolean(caps?.backends.includes('external'))
  const [mode, setMode] = useState<AddMode>(initialMode)
  const [name, setName] = useState(`ISP-${w.lines.length + 1}`)
  const [note, setNote] = useState('')
  const [quick, setQuick] = useState('')
  const [form, setForm] = useState<FormState>(() => initialFormForMode(initialMode))
  const [checked, setChecked] = useState<z.infer<typeof exitInfo>>()
  const [busy, setBusy] = useState<'check' | 'save'>()
  const [error, setError] = useState('')
  const [reveal, setReveal] = useState(false)
  const revision = useRef(0)

  function invalidate() {
    revision.current++
    setChecked(undefined)
  }

  const patch = (fields: Partial<FormState>) => {
    setForm((prev) => ({ ...prev, ...fields }))
    invalidate()
    setError('')
  }

  function switchMode(next: AddMode) {
    if (next === mode) return
    setMode(next)
    setQuick('')
    setError('')
    invalidate()
    if (next === 'direct') {
      setForm({ ...emptyForm, protocol: 'socks5', backend: 'auto', port: '1080' })
      return
    }
    const backend: ProxyBackend = next === 'local' ? 'local' : 'external'
    setForm((prev) => {
      if (prev.protocol !== 'socks5') {
        return { ...prev, backend }
      }
      return {
        ...emptyForm,
        protocol: 'hysteria2',
        backend,
        port: defaultPorts.hysteria2,
      }
    })
  }

  function switchProtocol(protocol: ExtendedProtocol) {
    setForm({
      ...emptyForm,
      protocol,
      backend: mode === 'external' ? 'external' : 'local',
      port: defaultPorts[protocol],
      security: protocol === 'vless' ? 'reality' : 'tls',
    })
    invalidate()
    setError('')
  }

  function handleTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, current: AddMode) {
    const idx = addModes.indexOf(current)
    let nextIdx = -1
    if (event.key === 'ArrowRight') nextIdx = (idx + 1) % addModes.length
    else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + addModes.length) % addModes.length
    else if (event.key === 'Home') nextIdx = 0
    else if (event.key === 'End') nextIdx = addModes.length - 1
    if (nextIdx === -1) return
    event.preventDefault()
    const next = addModes[nextIdx]
    switchMode(next)
    document.getElementById(`proxy-tab-${next}`)?.focus()
  }

  function parse(raw: string) {
    const result = parseProxyUri(raw)
    if (!result) {
      setError(
        '链接格式不正确，支持 SOCKS5 / Hysteria2 (hy2) / VLESS / Trojan / AnyTLS 分享链接或 host:port。',
      )
      return
    }
    const { spec, remark } = result
    let targetMode: AddMode = mode
    if (spec.protocol === 'socks5') {
      targetMode = 'direct'
    } else if (mode === 'direct') {
      const isXhttp = spec.protocol === 'vless' && spec.transport === 'xhttp'
      const localFits = localAvailable && (!isXhttp || caps?.localCore === 'mihomo')
      const extFits = externalAvailable && (!isXhttp || caps?.externalEngine === 'mihomo')
      targetMode = localFits
        ? 'local'
        : extFits
          ? 'external'
          : externalAvailable && !localAvailable
            ? 'external'
            : 'local'
    }
    const targetBackend: ProxyBackend = targetMode === 'external' ? 'external' : 'local'
    setMode(targetMode)
    if (spec.protocol === 'socks5') {
      patch({
        ...emptyForm,
        protocol: 'socks5',
        backend: 'auto',
        host: spec.host,
        port: String(spec.port),
        username: spec.username,
        password: spec.password,
      })
    } else if (spec.protocol === 'hysteria2') {
      patch({
        ...emptyForm,
        protocol: 'hysteria2',
        backend: targetBackend,
        host: spec.host,
        port: String(spec.port),
        password: spec.password,
        serverPorts: spec.serverPorts ?? '',
        hopInterval: spec.hopInterval ?? '',
        obfs: spec.obfs ?? '',
        obfsPassword: spec.obfsPassword ?? '',
        upMbps: spec.upMbps ? String(spec.upMbps) : '',
        downMbps: spec.downMbps ? String(spec.downMbps) : '',
        sni: spec.tls.sni ?? '',
        fp: spec.tls.fp ?? '',
        alpn: spec.tls.alpn?.join(',') ?? '',
        pinSHA256: spec.tls.pinSHA256 ?? '',
        ech: spec.tls.ech ?? '',
        insecure: Boolean(spec.tls.insecure),
      })
    } else if (spec.protocol === 'vless') {
      patch({
        ...emptyForm,
        protocol: 'vless',
        backend: targetBackend,
        host: spec.host,
        port: String(spec.port),
        uuid: spec.uuid,
        flow: spec.flow ?? '',
        encryption: spec.encryption ?? 'none',
        security: spec.security,
        transport: spec.transport,
        path: spec.path ?? '',
        transportHost: spec.transportHost ?? '',
        serviceName: spec.serviceName ?? '',
        xhttpMode: spec.xhttpMode ?? 'auto',
        sni: spec.tls?.sni ?? '',
        fp: spec.tls?.fp ?? '',
        alpn: spec.tls?.alpn?.join(',') ?? '',
        pinSHA256: spec.tls?.pinSHA256 ?? '',
        ech: spec.tls?.ech ?? '',
        insecure: Boolean(spec.tls?.insecure),
        publicKey: spec.reality?.publicKey ?? '',
        shortId: spec.reality?.shortId ?? '',
      })
    } else if (spec.protocol === 'trojan') {
      patch({
        ...emptyForm,
        protocol: 'trojan',
        backend: targetBackend,
        host: spec.host,
        port: String(spec.port),
        password: spec.password,
        security: spec.security,
        transport: spec.transport,
        path: spec.path ?? '',
        transportHost: spec.transportHost ?? '',
        serviceName: spec.serviceName ?? '',
        sni: spec.tls.sni ?? '',
        fp: spec.tls.fp ?? '',
        alpn: spec.tls.alpn?.join(',') ?? '',
        pinSHA256: spec.tls.pinSHA256 ?? '',
        ech: spec.tls.ech ?? '',
        insecure: Boolean(spec.tls.insecure),
        publicKey: spec.reality?.publicKey ?? '',
        shortId: spec.reality?.shortId ?? '',
      })
    } else {
      patch({
        ...emptyForm,
        protocol: 'anytls',
        backend: targetBackend,
        host: spec.host,
        port: String(spec.port),
        password: spec.password,
        idleSessionCheckInterval: spec.idleSessionCheckInterval ?? '',
        idleSessionTimeout: spec.idleSessionTimeout ?? '',
        minIdleSession: spec.minIdleSession !== undefined ? String(spec.minIdleSession) : '',
        sni: spec.tls.sni ?? '',
        fp: spec.tls.fp ?? '',
        alpn: spec.tls.alpn?.join(',') ?? '',
        pinSHA256: spec.tls.pinSHA256 ?? '',
        ech: spec.tls.ech ?? '',
        insecure: Boolean(spec.tls.insecure),
      })
    }
    if (remark && /^ISP-\d+$/.test(name)) setName(remark.slice(0, 64))
    setQuick('')
    notify(`已解析 ${protocolLabels[spec.protocol]} 链接，请核对后检测出口`)
  }

  async function check() {
    const built = buildPayload(
      mode === 'direct'
        ? { ...form, protocol: 'socks5' }
        : { ...form, backend: mode === 'external' ? 'external' : 'local' },
    )
    if (built.error || !built.payload) {
      setError(built.error ?? '请检查线路参数。')
      return
    }
    setError('')
    if (busy) return
    invalidate()
    const mark = revision.current
    setBusy('check')
    try {
      const data = await post('lines/check', built.payload, exitInfo)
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
      setForm(emptyForm)
      setMode('direct')
      invalidate()
      await refresh(true)
      notify('已保存线路，可前往我的号池添加账号')
      onSaved?.()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(undefined)
    }
  }

  if (resourceFull(w.user, 'lines'))
    return (
      <div className="note">
        已达到 {w.user.quotas.lines} 条线路上限。如需增加名额，请联系管理员。
      </div>
    )

  const modeReady = mode === 'direct' || (mode === 'local' ? localAvailable : externalAvailable)
  const activeEngine =
    mode === 'local' ? caps?.localCore : mode === 'external' ? caps?.externalEngine : undefined
  const activeProtocol: ProxyProtocol = mode === 'direct' ? 'socks5' : form.protocol
  const showTls =
    activeProtocol === 'hysteria2' ||
    activeProtocol === 'trojan' ||
    activeProtocol === 'anytls' ||
    (activeProtocol === 'vless' && form.security !== 'none')
  const showReality =
    (activeProtocol === 'vless' || activeProtocol === 'trojan') && form.security === 'reality'
  const showTransport = activeProtocol === 'vless' || activeProtocol === 'trojan'
  const modeTabs: { id: AddMode; title: string; subtitle: string }[] = [
    { id: 'direct', title: '直连 / SOCKS5', subtitle: '公网 ISP · v2rayN/A' },
    {
      id: 'local',
      title: '本地核心',
      subtitle: localAvailable ? (caps?.localCore ?? '已启用') : '未启用',
    },
    {
      id: 'external',
      title: '外置核心',
      subtitle: externalAvailable
        ? `${caps?.externalEngine ?? '核心'} · ${caps?.externalCore === 'sidecar' ? 'Sidecar' : '共享配置'}`
        : '未启用',
    },
  ]

  return (
    <form
      className="line-form proxy-form"
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
      autoComplete="off"
    >
      <div className="proxy-mode-tabs railTabs under" role="tablist" aria-label="选择添加方式">
        {modeTabs.map((tab) => (
          <button
            key={tab.id}
            id={`proxy-tab-${tab.id}`}
            type="button"
            role="tab"
            className="proxy-mode-tab"
            aria-selected={mode === tab.id}
            aria-controls="proxy-mode-panel"
            tabIndex={mode === tab.id ? 0 : -1}
            onClick={() => switchMode(tab.id)}
            onKeyDown={(e) => handleTabKeyDown(e, tab.id)}
          >
            <span>{tab.title}</span>
          </button>
        ))}
      </div>
      <div className="proxy-mode-meta">
        <small>
          {mode === 'direct'
            ? '公网代理或可信的本机代理端口 · 远端 DNS'
            : mode === 'local'
              ? `本地 sing-box / mihomo 独立核心${modeReady ? '' : '（当前未启用）'} · 远端 DNS`
              : `Sidecar 或共享配置的外置容器${modeReady ? '' : '（当前未启用）'} · 远端 DNS`}
        </small>
      </div>

      <div
        id="proxy-mode-panel"
        role="tabpanel"
        aria-labelledby={`proxy-tab-${mode}`}
        className="stack proxy-mode-panel"
      >
        <div className="formgrid">
          <label className="field" data-tour="line">
            ISP 名称
            <input
              id="isp-name"
              data-focus
              value={name}
              maxLength={64}
              placeholder="例如 新加坡 · 开发"
              onChange={(e) => setName(e.target.value)}
              required
            />
          </label>
          <label className="field">
            备注
            <input
              placeholder="地区、运营商或用途"
              maxLength={120}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
        </div>
        <div className="row name-presets">
          <small>快捷后缀</small>
          {['Plus主力', 'Pro专线'].map((s) => (
            <button
              type="button"
              key={s}
              className="btn bare link small"
              onClick={() => setName((name.split(' · ')[0] + ' · ' + s).slice(0, 64))}
            >
              {s}
            </button>
          ))}
        </div>

        <div className="quick-parse field">
          <label htmlFor="quick">分享链接</label>
          <div className="row">
            <input
              type={reveal ? 'text' : 'password'}
              autoComplete="new-password"
              value={quick}
              id="quick"
              aria-label="快速解析导入"
              placeholder={
                mode === 'direct'
                  ? 'socks5://isp.example.com:1080 或 host:port'
                  : 'hy2://、vless://、trojan://、anytls://'
              }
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
            {mode === 'direct'
              ? '支持 SOCKS5 / SOCKS5H 地址或 HOST:PORT:USERNAME:PASSWORD；粘贴其他协议链接会自动切换到对应模式。'
              : '支持 Hysteria2 (hy2) / VLESS / Trojan / AnyTLS 分享链接，自动填入当前核心模式。'}
          </small>
        </div>

        {!modeReady && mode === 'local' && (
          <div className="warning">
            当前实例未启用本地代理核心。请在启动环境中配置 <code>ROUTER_PROXY_CORE_BIN</code>
            （及可选 <code>ROUTER_PROXY_CORE_TYPE=sing-box|mihomo</code>
            ）后重启服务；若使用 v2rayN / v2rayA 本地 SOCKS5 端口，请切回「直连 / SOCKS5」。
          </div>
        )}

        {!modeReady && mode === 'external' && (
          <div className="warning">
            当前实例未启用外置代理核心。请在启动环境中配置 Sidecar 控制面（
            <code>ROUTER_PROXY_EXTERNAL_URL</code> + <code>ROUTER_PROXY_EXTERNAL_TOKEN</code>
            ）或共享配置热重载（<code>ROUTER_PROXY_EXTERNAL_CONFIG_PATH</code>）后重启服务。
          </div>
        )}

        {mode !== 'direct' && (
          <div className="formgrid">
            <div className="field">
              接入协议
              <Select
                label="接入协议"
                value={activeProtocol}
                onChange={(v) => {
                  const found = extendedProtocols.find((p) => p === v)
                  if (found) switchProtocol(found)
                }}
                options={extendedProtocols.map((p) => ({
                  value: p,
                  label: protocolLabels[p],
                }))}
              />
            </div>
            <label className="field">
              当前执行后端
              <input
                readOnly
                value={
                  mode === 'local'
                    ? localAvailable
                      ? `本地核心（${caps?.localCore ?? 'sing-box'}）`
                      : '本地核心（未启用）'
                    : externalAvailable
                      ? `外置核心（${caps?.externalEngine ?? 'sing-box'} · ${caps?.externalCore === 'sidecar' ? 'Sidecar' : '共享配置'}）`
                      : '外置核心（未启用）'
                }
              />
            </label>
          </div>
        )}

        {mode !== 'direct' &&
          activeProtocol === 'vless' &&
          form.transport === 'xhttp' &&
          activeEngine === 'sing-box' && (
            <div className="warning">
              当前{mode === 'local' ? '本地' : '外置'}核心为 <code>sing-box</code>，不支持 VLESS
              XHTTP 传输。请切换到 <code>mihomo</code> 核心或改用 WS / gRPC / TCP。
            </div>
          )}

        <div className="formgrid line-address">
          <label className="field">
            代理主机
            <input
              value={form.host}
              maxLength={253}
              onChange={(e) => {
                const raw = e.target.value
                const parsed = raw.includes('://') || raw.includes(':') ? parseProxyUri(raw) : null
                if (parsed) {
                  parse(raw)
                } else {
                  patch({ host: raw })
                }
              }}
              placeholder="粘贴主机或分享链接自动拆分"
            />
          </label>
          <label className="field">
            {activeProtocol === 'hysteria2' ? '主端口' : '端口'}
            <input
              value={form.port}
              inputMode="numeric"
              onChange={(e) => patch({ port: e.target.value })}
            />
          </label>
        </div>

        {activeProtocol === 'socks5' && (
          <div className="formgrid">
            <label className="field">
              认证用户名（可选）
              <input
                autoComplete="off"
                placeholder="无认证可留空"
                value={form.username}
                onChange={(e) => patch({ username: e.target.value })}
              />
            </label>
            <label className="field">
              认证密码（可选）
              <input
                type={reveal ? 'text' : 'password'}
                autoComplete="new-password"
                placeholder="无认证可留空"
                value={form.password}
                onChange={(e) => patch({ password: e.target.value })}
              />
            </label>
          </div>
        )}

        {(activeProtocol === 'hysteria2' ||
          activeProtocol === 'trojan' ||
          activeProtocol === 'anytls') && (
          <label className="field">
            {protocolLabels[activeProtocol]} 认证密码
            <input
              type={reveal ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="填写服务端密码（Hysteria2 userpass 模式可填 user:pass）"
              value={form.password}
              onChange={(e) => patch({ password: e.target.value })}
            />
          </label>
        )}

        {activeProtocol === 'vless' && (
          <div className="formgrid">
            <label className="field">
              UUID
              <input
                type={reveal ? 'text' : 'password'}
                autoComplete="new-password"
                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                value={form.uuid}
                onChange={(e) => patch({ uuid: e.target.value })}
              />
            </label>
            <label className="field">
              流控（flow，可选）
              <input
                placeholder="例如 xtls-rprx-vision"
                value={form.flow}
                onChange={(e) => patch({ flow: e.target.value })}
              />
            </label>
          </div>
        )}

        {activeProtocol === 'hysteria2' && (
          <div className="stack-sm">
            <div className="formgrid">
              <label className="field">
                端口跳跃范围（可选）
                <input
                  placeholder="20000-30000 或 123,5000-6000"
                  value={form.serverPorts}
                  onChange={(e) => patch({ serverPorts: e.target.value })}
                />
              </label>
              <label className="field">
                跳跃间隔（可选）
                <input
                  placeholder="例如 30s"
                  value={form.hopInterval}
                  onChange={(e) => patch({ hopInterval: e.target.value })}
                />
              </label>
            </div>
            <div className="formgrid">
              <div className="field">
                <label htmlFor="hy2-obfs">混淆类型</label>
                <Select
                  id="hy2-obfs"
                  label="混淆类型"
                  value={form.obfs}
                  onChange={(v) => patch({ obfs: v as '' | 'salamander' })}
                  options={[
                    { value: '', label: '无混淆' },
                    { value: 'salamander', label: 'salamander' },
                  ]}
                />
              </div>
              {form.obfs === 'salamander' && (
                <label className="field">
                  混淆密码
                  <input
                    type={reveal ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={form.obfsPassword}
                    onChange={(e) => patch({ obfsPassword: e.target.value })}
                  />
                </label>
              )}
            </div>
            <div className="formgrid">
              <label className="field">
                上行带宽 Mbps（可选）
                <input
                  inputMode="numeric"
                  placeholder="例如 50"
                  value={form.upMbps}
                  onChange={(e) => patch({ upMbps: e.target.value })}
                />
              </label>
              <label className="field">
                下行带宽 Mbps（可选）
                <input
                  inputMode="numeric"
                  placeholder="例如 200"
                  value={form.downMbps}
                  onChange={(e) => patch({ downMbps: e.target.value })}
                />
              </label>
            </div>
          </div>
        )}

        {showTransport && (
          <div className="stack-sm">
            <div className="formgrid">
              <div className="field">
                <label htmlFor="proxy-security">安全层</label>
                <Select
                  id="proxy-security"
                  label="安全层"
                  value={form.security}
                  onChange={(v) => patch({ security: v as ProxySecurity })}
                  options={[
                    ...(activeProtocol === 'vless' ? [{ value: 'none', label: '无（none）' }] : []),
                    { value: 'tls', label: 'TLS' },
                    { value: 'reality', label: 'REALITY' },
                  ]}
                />
              </div>
              <div className="field">
                <label htmlFor="proxy-transport">传输协议</label>
                <Select
                  id="proxy-transport"
                  label="传输协议"
                  value={form.transport}
                  onChange={(v) => patch({ transport: v as VlessTransport })}
                  options={(activeProtocol === 'vless' ? vlessTransports : trojanTransports).map(
                    (t) => ({
                      value: t,
                      label: `${t.toUpperCase()}${t === 'xhttp' ? '（需 mihomo）' : ''}`,
                    }),
                  )}
                />
              </div>
            </div>
            {(form.transport === 'ws' ||
              form.transport === 'httpupgrade' ||
              form.transport === 'xhttp') && (
              <div className="formgrid">
                <label className="field">
                  路径（path，可选）
                  <input
                    placeholder="/ws"
                    value={form.path}
                    onChange={(e) => patch({ path: e.target.value })}
                  />
                </label>
                <label className="field">
                  伪装 Host（可选）
                  <input
                    placeholder="默认同 SNI"
                    value={form.transportHost}
                    onChange={(e) => patch({ transportHost: e.target.value })}
                  />
                </label>
              </div>
            )}
            {form.transport === 'xhttp' && (
              <div className="field">
                <label htmlFor="proxy-xhttp-mode">XHTTP 模式</label>
                <Select
                  id="proxy-xhttp-mode"
                  label="XHTTP 模式"
                  value={form.xhttpMode}
                  onChange={(v) => patch({ xhttpMode: v as XhttpMode })}
                  options={xhttpModes}
                />
              </div>
            )}
            {form.transport === 'grpc' && (
              <label className="field">
                gRPC serviceName
                <input
                  placeholder="grpc-service"
                  value={form.serviceName}
                  onChange={(e) => patch({ serviceName: e.target.value })}
                />
              </label>
            )}
          </div>
        )}

        {showReality && (
          <div className="formgrid">
            <label className="field">
              REALITY Public Key（pbk）
              <input
                type={reveal ? 'text' : 'password'}
                autoComplete="new-password"
                value={form.publicKey}
                onChange={(e) => patch({ publicKey: e.target.value })}
              />
            </label>
            <label className="field">
              REALITY Short ID（sid，可选）
              <input
                maxLength={16}
                placeholder="十六进制，最长 16 位"
                value={form.shortId}
                onChange={(e) => patch({ shortId: e.target.value })}
              />
            </label>
          </div>
        )}

        {activeProtocol === 'anytls' && (
          <div className="formgrid">
            <label className="field">
              空闲检查间隔（可选）
              <input
                placeholder="例如 30s"
                value={form.idleSessionCheckInterval}
                onChange={(e) => patch({ idleSessionCheckInterval: e.target.value })}
              />
            </label>
            <label className="field">
              最小热会话数（可选）
              <input
                inputMode="numeric"
                placeholder="0-64"
                value={form.minIdleSession}
                onChange={(e) => patch({ minIdleSession: e.target.value })}
              />
            </label>
          </div>
        )}

        {showTls && (
          <div className="stack-sm">
            <div className="formgrid">
              <label className="field">
                SNI（server_name，可选）
                <input
                  placeholder="默认同代理主机"
                  value={form.sni}
                  onChange={(e) => patch({ sni: e.target.value })}
                />
              </label>
              <label className="field">
                uTLS 指纹（fp，可选）
                <input
                  placeholder="chrome / firefox / safari"
                  value={form.fp}
                  onChange={(e) => patch({ fp: e.target.value })}
                />
              </label>
            </div>
            <div className="formgrid">
              <label className="field">
                ALPN（逗号分隔，可选）
                <input
                  placeholder="h2,http/1.1"
                  value={form.alpn}
                  onChange={(e) => patch({ alpn: e.target.value })}
                />
              </label>
              <label className="field">
                证书 SPKI 指纹 pinSHA256（可选）
                <input
                  placeholder="Base64 或 64 位十六进制"
                  value={form.pinSHA256}
                  onChange={(e) => patch({ pinSHA256: e.target.value })}
                />
              </label>
            </div>
            <label className="row wrap">
              <input
                type="checkbox"
                checked={form.insecure}
                disabled={!allowInsecure && !form.insecure}
                onChange={(e) => patch({ insecure: e.target.checked })}
              />
              <span>
                跳过 TLS 证书校验（insecure）
                {!allowInsecure &&
                  !form.insecure &&
                  ' — 当前实例默认禁用，请优先使用 pinSHA256 锁定'}
                {!allowInsecure &&
                  form.insecure &&
                  ' — 当前实例禁止跳过校验，请取消勾选并改用 pinSHA256'}
              </span>
            </label>
          </div>
        )}
      </div>

      <div className="line-form-foot" data-tour="check">
        {error && (
          <div role="alert" className="warning">
            {error}
          </div>
        )}
        {checked ? (
          <p className="note proxy-check-result" role="status">
            检测通过 · 出口 {checked.exitIp}
            {checked.country && ' ' + checked.country} · {checked.latency} ms · 请在 5 分钟内保存
          </p>
        ) : (
          <p className="note proxy-check-result">完成检测并确认出口 IP 后，即可保存该线路。</p>
        )}
        <div className="between proxy-form-actions">
          <button
            type="button"
            className="btn"
            disabled={!!busy || !form.host.trim() || !!quick.trim() || !modeReady}
            aria-busy={busy === 'check'}
            onClick={check}
          >
            <Network size={16} />
            {busy === 'check' ? '正在检测…' : '检测连接与出口'}
          </button>
          <button
            className="btn primary"
            aria-busy={busy === 'save'}
            disabled={!!busy || !checked || !name.trim()}
          >
            {busy === 'save' ? '正在保存…' : '保存专属 ISP 配置'}
          </button>
        </div>
      </div>
    </form>
  )
}

export function ProxyPage() {
  const { workspace: w, session } = useWorkspace()
  const caps = session.proxy
  const [add, setAdd] = useState<{ mode: AddMode; seq: number } | null>(null)
  const openAdd = (mode: AddMode) => setAdd((prev) => ({ mode, seq: (prev?.seq ?? 0) + 1 }))
  const full = resourceFull(w.user, 'lines')
  const coreSummary = [
    'SOCKS5H 直连',
    caps?.localCore ? `本地核心 (${caps.localCore})` : '',
    caps?.externalEngine
      ? `外置核心 (${caps.externalEngine} · ${caps.externalCore === 'sidecar' ? 'Sidecar' : '共享配置'})`
      : '',
  ]
    .filter(Boolean)
    .join(' / ')
  const refItems: { mode: AddMode; title: string; desc: string }[] = [
    { mode: 'direct', title: '直连 / SOCKS5', desc: '连接公网 ISP 或可信的本机代理端口' },
    {
      mode: 'local',
      title: '本地核心',
      desc: caps?.localCore
        ? `由本地 ${caps.localCore} 启动独立进程 · 已启用`
        : '由 sing-box 或 mihomo 启动独立进程（当前未启用）',
    },
    {
      mode: 'external',
      title: '外置核心',
      desc: caps?.externalEngine
        ? `连接外置 ${caps.externalEngine}（${caps.externalCore === 'sidecar' ? 'Sidecar' : '共享配置'}）`
        : '连接 Sidecar 或共享配置的外置容器（当前未启用）',
    },
  ]

  return (
    <div className="proxy-page">
      <PageTitle title="我的 ISP">
        <Refresh message="已刷新线路状态">刷新状态</Refresh>
        <button
          type="button"
          className="btn primary"
          disabled={full}
          onClick={() => openAdd('direct')}
        >
          <Plus size={16} />
          添加线路
        </button>
      </PageTitle>

      {full && (
        <div className="warning" role="status">
          ISP 线路已达到 {w.user.quotas.lines} 条上限。如需增加名额，请联系管理员。
        </div>
      )}
      <LineMonitor onAdd={full ? undefined : () => openAdd('direct')} />

      <section className="proxy-ref">
        <div className="sub">
          <h2>线路配置参考</h2>
        </div>
        <div className="list">
          {refItems.map((item) => (
            <div className="record pref" key={item.mode}>
              <div>
                <b>{item.title}</b>
                <small>{item.desc}</small>
              </div>
              <button
                type="button"
                className="btn bare link"
                aria-label={'配置 ' + item.title}
                disabled={full}
                onClick={() => openAdd(item.mode)}
              >
                配置
                <ChevronRight size={14} />
              </button>
            </div>
          ))}
        </div>
        <dl className="proxy-facts">
          <div>
            <dt>支持协议</dt>
            <dd>{caps?.protocols.map((p) => protocolLabels[p]).join(' / ') || 'SOCKS5H'}</dd>
          </div>
          <div>
            <dt>当前核心</dt>
            <dd>{coreSummary}</dd>
          </div>
          <div>
            <dt>DNS 策略</dt>
            <dd>远端解析（示例主机 isp.example.com:1080）</dd>
          </div>
        </dl>
        <div className="note proxy-trust-note">
          <strong>请使用可信代理</strong>
          <p>
            API Key 和已绑定 ISP 的 ChatGPT
            账号通过对应线路调用模型，授权码兑换、续期和撤销也使用绑定线路；所有模式均禁止回退直连，未绑定的个人连接从本机直连
            OpenAI。
          </p>
        </div>
      </section>

      <div className="between proxy-bottom">
        <small className="proxy-trust">
          <LockKeyhole size={13} />
          凭据服务端加密存储 · 默认线路只影响新增账号预选
        </small>
        <Link className="text-link" to={w.lines.length ? '/accounts' : '/guide'}>
          {w.lines.length ? '前往我的号池' : '查看接入指南'}
          <ArrowRight size={14} />
        </Link>
      </div>

      {add && (
        <Modal
          key={add.seq}
          size="drawer"
          title="添加专属 ISP"
          onClose={() => setAdd(null)}
          className="proxy-form-drawer"
        >
          <LineForm initialMode={add.mode} onSaved={() => setAdd(null)} />
        </Modal>
      )}
    </div>
  )
}
