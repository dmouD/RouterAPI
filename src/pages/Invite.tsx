import { useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import {
  ArrowRight,
  Download,
  Gift,
  Link2,
  RotateCcw,
  ShieldCheck,
  UserPlus,
  Users,
} from 'lucide-react'
import {
  Confirm,
  Modal,
  CopyButton,
  Empty,
  PageTitle,
  Refresh,
  type Confirmation,
} from '../components/ui'
import { useWorkspace } from '../components/Workspace'
import { download } from '../lib/browser'
import '../styles/extra.css'

export function Invite() {
  const { workspace, perform } = useWorkspace()
  const [preview, setPreview] = useState(false)
  const active = workspace.guests.filter((g) => g.active).length
  const [pending, setPending] = useState<Confirmation | null>(null)
  const url = new URL('/i/' + workspace.invite, location.origin).href
  function reset() {
    setPending({
      title: '重置邀请码',
      description: '重置后，原有的链接和二维码将立即失效。此操作无法撤销。',
      confirm: '重置',
      action: () => void perform('invite/reset', {}, '已更新邀请链接'),
    })
  }
  function save() {
    const svg = document.querySelector('#invite-code')
    if (svg) download('invitation.svg', new XMLSerializer().serializeToString(svg), 'image/svg+xml')
  }
  return (
    <>
      <PageTitle
        icon={UserPlus}
        eyebrow="MEMBER INVITATION"
        title="邀请注册"
        description="分享专属邀请链接或二维码，好友无需填写 CDK 即可开通独立的私人工作空间。"
      >
        <Refresh>刷新数据</Refresh>
      </PageTitle>
      <div className="stack-lg">
        <section className="panel invitation">
          <div className="row between wrap">
            <h2 className="row">
              <span className="symbol">
                <Gift />
              </span>
              专属免 CDK 通道已就绪
            </h2>
            <button className="btn small" onClick={reset}>
              <RotateCcw />
              重置邀请码
            </button>
          </div>
          <div className="invite-content">
            <div className="stack">
              <span className="badge green">每成功上号 1 人，奖励 +2 名额</span>
              <h3 className="row">
                <Link2 />
                专属免 CDK 邀请链接
              </h3>
              <code>{url}</code>
              <div className="row wrap">
                <CopyButton className="primary" value={url}>
                  复制邀请链接
                </CopyButton>
                <button className="btn" onClick={() => setPreview(true)}>
                  预览邀请页
                  <ArrowRight />
                </button>
              </div>
              <p>请仅向可信的人分享链接。持有链接的人可以注册，重置后旧链接失效。</p>
            </div>
            <div className="stack center">
              <QRCodeSVG
                id="invite-code"
                size={168}
                level="M"
                value={url}
                marginSize={3}
                title="邀请注册二维码"
              />
              <button className="text-link" onClick={save}>
                <Download />
                保存二维码
              </button>
            </div>
          </div>
        </section>
        <div className="grid-3 invite-stats">
          {['累计邀请注册', '已成功上号', '获得奖励名额'].map((s, i) => (
            <section className="panel padded" key={s}>
              <p>{s}</p>
              <h1>{[workspace.guests.length, active, active * 2][i]}</h1>
            </section>
          ))}
        </div>
        <div className="note">
          <ShieldCheck />
          每位受邀用户都拥有独立工作空间。双方账号、密钥和 ISP 出口互不可见。
        </div>
        <section className="panel">
          <div className="panel-head">
            <h2>
              邀请记录<span className="badge count">{workspace.guests.length}</span>
            </h2>
          </div>
          {workspace.guests.length ? (
            workspace.guests.map((g, i) => (
              <div className="resource-row" key={i}>
                <div>
                  <b>{g.email}</b>
                  <small>{new Date(g.joined).toLocaleString('zh-CN')}</small>
                </div>
                <span className={'badge' + (g.active ? ' green' : '')}>
                  {g.active ? '已成功上号 · +2' : '已注册'}
                </span>
              </div>
            ))
          ) : (
            <Empty title="暂无邀请记录" icon={Users}>
              完成邀请注册后，可在此处查看进度。
            </Empty>
          )}
        </section>
      </div>
      {preview && (
        <Modal
          title="免 CDK 邀请注册"
          onClose={() => setPreview(false)}
          description="受邀用户打开链接即可创建自己的工作空间。请在未登录的浏览器中打开此链接。"
        >
          <div className="stack">
            <code className="secret-text">{url}</code>
            <CopyButton value={url}>复制邀请链接</CopyButton>
          </div>
        </Modal>
      )}
      <Confirm value={pending} close={() => setPending(null)} />
    </>
  )
}
