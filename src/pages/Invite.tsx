import { useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { ArrowUpRight, Download, RotateCcw, Users } from 'lucide-react'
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
import '../styles/invite.css'

export function Invite() {
  const { workspace, perform } = useWorkspace()
  const [preview, setPreview] = useState(false)
  const active = workspace.guests.filter((g) => g.active).length
  const { stackRewards, reward, accounts } = workspace.user.quotas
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
    <div className="invite">
      <PageTitle title="邀请注册">
        <Refresh label="刷新数据" />
        <button type="button" className="btn" onClick={reset}>
          <RotateCcw size={15} />
          重置邀请码
        </button>
      </PageTitle>
      <section className="share">
        <div className="stack">
          <div className="sub">
            <h2>专属免 CDK 邀请链接</h2>
          </div>
          <div className="address invitation">
            <code>{url}</code>
            <CopyButton className="primary" value={url}>
              复制链接
            </CopyButton>
          </div>
          <small className="share-note">
            请仅向可信的人分享链接。持有链接的人可以注册，重置后旧链接失效。
            {stackRewards
              ? '每位受邀用户首次添加 API Key 账号后，你的 API Key 账号名额增加 2 个。'
              : '管理员已将你的 API Key 账号上限固定为 ' + accounts + ' 个，邀请奖励暂不计入。'}
          </small>
          <button
            type="button"
            className="btn bare link preview-invite"
            onClick={() => setPreview(true)}
          >
            预览邀请页
            <ArrowUpRight size={14} />
          </button>
        </div>
        <div className="qr">
          <QRCodeSVG
            id="invite-code"
            size={168}
            level="M"
            value={url}
            marginSize={3}
            title="邀请注册二维码"
          />
          <button type="button" className="text-link" onClick={save}>
            <Download size={15} />
            保存二维码
          </button>
        </div>
      </section>
      <div className="metrics invite-metrics">
        <div>
          <span>累计邀请注册</span>
          <strong>{workspace.guests.length}</strong>
          <small>人</small>
        </div>
        <div>
          <span>已成功上号</span>
          <strong>{active}</strong>
          <small>{stackRewards ? '每人增加 2 个名额' : '当前不叠加奖励'}</small>
        </div>
        <div>
          <span>{stackRewards ? '获得奖励名额' : '未计入的奖励名额'}</span>
          <strong>
            {stackRewards ? '+' : ''}
            {reward}
          </strong>
          <small>个 API Key 账号名额</small>
        </div>
      </div>
      <section className="invite-records">
        <div className="sub between">
          <h2>邀请记录</h2>
          <small className="muted">{workspace.guests.length} 位成员</small>
        </div>
        <div className="list">
          {workspace.guests.length ? (
            workspace.guests.map((g, i) => (
              <div className="record pref" key={i}>
                <div>
                  <b>{g.email}</b>
                  <small>{new Date(g.joined).toLocaleString('zh-CN')}</small>
                </div>
                <span className={'status' + (g.active ? '' : ' off')}>
                  <i />
                  {g.active ? (stackRewards ? '已成功上号 · +2' : '已成功上号') : '已注册'}
                </span>
              </div>
            ))
          ) : (
            <Empty title="暂无邀请记录" icon={Users}>
              完成邀请注册后，可在此处查看进度。
            </Empty>
          )}
        </div>
      </section>
      <small className="invite-footnote">
        受邀成员的账号、密钥与线路各自隔离；每位受邀用户都拥有独立工作空间，双方密钥和 ISP
        出口互不可见。
      </small>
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
    </div>
  )
}
