import { useState } from 'react'
import { Link } from 'react-router'
import { ArrowRight, Plus } from 'lucide-react'
import { message, submit } from '../lib/api'
import { protocolNames } from '../lib/key-permissions'
import { describeOutlet } from '../lib/outlet'
import { resourceFull } from '../lib/quota-form'
import { channelAllowsOutlet, type Channel, type OutletBinding } from '../lib/workspace'
import { Confirm, LoadError, LoadingBlock, Modal, Select, type Confirmation } from './ui'
import { usePlans } from './usePlans'
import { useWorkspace } from './Workspace'

export function ChannelMembers({
  channel,
  outletLabel,
  close,
}: {
  channel: Channel
  outletLabel: string
  close: () => void
}) {
  const { workspace, refresh } = useWorkspace()
  const plan = channel.scope === 'chatgpt'
  const { profiles, loading, issue, retry } = usePlans({ enabled: plan })
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState('')
  const others = workspace.channels.filter(
    (item) =>
      item.id !== channel.id &&
      item.scope === channel.scope &&
      item.protocol === channel.protocol &&
      item.upstreamId === channel.upstreamId,
  )
  const add = '/accounts?' + (plan ? 'planChannel=' : 'channel=') + encodeURIComponent(channel.id)
  const configured = plan || workspace.upstreams.some((item) => item.id === channel.upstreamId)

  function move(binding: OutletBinding & { id: string }, name: string, from: Channel, to: Channel) {
    const eligible = channelAllowsOutlet(to, binding, workspace.lines)
    const pausesPool =
      plan &&
      (to.policy === 'inherit' ? workspace.user.planPolicy : to.policy) === 'pool_pause' &&
      profiles.some((profile) => profile.id === binding.id && profile.pool?.paused)
    setConfirmation({
      title: '移动账号',
      description:
        '将「' +
        name +
        '」从「' +
        from.name +
        '」移至「' +
        to.name +
        '」后，仅授权原渠道的密钥将无法再调用此账号。目标渠道的密钥可按权限调用它。' +
        (eligible ? '' : '当前出口不符合目标渠道要求，移入后暂时无法调度此账号。') +
        (pausesPool ? '此账号已暂停，移入后目标渠道将触发整池熔断。' : '') +
        '此账号正在进行的网关调用和智商测试会中止，原会话将重新分配。定时任务会保留，运行时重新检查权限。',
      confirm: '确认移动',
      action: async () => {
        setBusy(true)
        setError('')
        setResult('')
        try {
          await submit('channels/move', { id: to.id, accountId: binding.id, confirm: true })
          await refresh(true)
          setResult('已将「' + name + '」移至「' + to.name + '」。')
        } catch (e) {
          setError(message(e))
          await refresh()
        } finally {
          setBusy(false)
        }
      },
    })
  }

  function rows(source: Channel) {
    const here = source.id === channel.id
    return source.accountIds.map((id) => {
      const profile = plan ? profiles.find((p) => p.id === id && p.pool) : undefined
      const account = plan ? undefined : workspace.accounts.find((a) => a.id === id)
      const binding = profile ?? account
      if (!binding)
        return (
          <div className="record" key={id}>
            账号资料已变动，请刷新渠道。
          </div>
        )
      const outlet = describeOutlet(binding, workspace.lines)
      const route = outlet.current
        ? '当前出口 · ' + outlet.current.name
        : profile && !profile.lineId
          ? '直连 OpenAI'
          : '出口不可用'
      const accountUrl = '/accounts?' + (plan ? 'profile=' : 'account=') + encodeURIComponent(id)
      const name = account?.name || profile?.label || profile?.email || '未命名账号'
      const status =
        account?.status ??
        (profile?.pool?.paused ? '已暂停' : profile?.status === 'ready' ? '已授权' : '待授权')
      return (
        <div className="record channel-member" key={id}>
          <div>
            <b>{name}</b>
            <small>
              {!here && source.name + ' · '}
              {status} · {route}
            </small>
            {binding.lineId && <small>{outlet.summary}</small>}
            {!channelAllowsOutlet(channel, binding, workspace.lines) && (
              <small className="channel-outlet-warning">
                当前出口不符合{here ? '本' : '目标'}渠道要求
              </small>
            )}
            <Link className="text-link" to={accountUrl} aria-label={'查看' + name + '的线路设置'}>
              账号与线路
              <ArrowRight />
            </Link>
          </div>
          {here ? (
            others.length > 0 && (
              <Select
                label={'将' + name + '移至'}
                disabled={busy}
                value=""
                options={[
                  { value: '', label: '移至其他渠道', disabled: true },
                  ...others.map((item) => ({
                    value: item.id,
                    label: item.name + (item.enabled ? '' : '（已停用）'),
                    disabled: !item.enabled,
                  })),
                ]}
                onChange={(value) => {
                  const target = others.find((item) => item.id === value)
                  if (target) move(binding, name, source, target)
                }}
              />
            )
          ) : (
            <button
              className="btn small"
              disabled={busy || !channel.enabled}
              onClick={() => move(binding, name, source, channel)}
            >
              移入
              <ArrowRight />
            </button>
          )}
        </div>
      )
    })
  }

  return (
    <>
      <Modal
        title="管理账号"
        size="drawer"
        className="channel-members"
        onClose={() => !busy && close()}
      >
        <div className="between">
          <h3>{channel.name}</h3>
          {!configured ? (
            <small>上游未配置，请联系管理员。</small>
          ) : !plan && resourceFull(workspace.user, 'accounts') ? (
            <small>API Key 账号名额已满，仍可移动已有账号。</small>
          ) : channel.enabled ? (
            <Link to={add} className="btn small">
              <Plus />
              {plan ? '前往我的号池' : '添加 API Key'}
            </Link>
          ) : (
            <small>启用渠道后可添加账号。</small>
          )}
        </div>
        <small>
          {protocolNames[channel.protocol]} · 网关 ISP 出口 · {outletLabel}
        </small>
        <p>
          只可在类型、上游和协议均相同的渠道间移动账号。更换协议需重新接入并质检。
          {plan && '前往「我的号池」完成授权和质检，加入套餐号池时选择本渠道。'}
          移动后保留账号的主备 ISP 设置。
        </p>
        {error && (
          <div className="warning" role="alert">
            {error}
          </div>
        )}
        {result && <p role="status">{result}</p>}
        {loading ? (
          <LoadingBlock label="正在读取套餐账号" />
        ) : issue ? (
          <LoadError issue={issue} retry={retry} />
        ) : (
          <>
            <div className="stack-sm">
              <h3>本渠道 · {channel.accountIds.length}</h3>
              {channel.accountIds.length ? (
                <div className="list">{rows(channel)}</div>
              ) : (
                <small>本渠道暂无账号。</small>
              )}
            </div>
            <div className="stack-sm">
              <h3>可移入的账号</h3>
              {!channel.enabled && <small>启用此渠道后才可移入账号。</small>}
              {others.some((item) => item.accountIds.length) ? (
                <div className="list">{others.flatMap(rows)}</div>
              ) : (
                <small>同上游、同协议的其他渠道暂无账号可移入。</small>
              )}
            </div>
          </>
        )}
      </Modal>
      <Confirm value={confirmation} close={() => setConfirmation(null)} />
    </>
  )
}
