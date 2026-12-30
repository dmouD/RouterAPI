import { CircleCheck, CircleX, Info } from 'lucide-react'
import { Link } from 'react-router'
import { AdminState, adminTime, useAdminQuery } from './AdminUI'
import { CopyButton, Modal } from './ui'
import { useWorkspace } from './Workspace'
import { share } from '../lib/usage'
import { protocolNames } from '../lib/key-permissions'
import {
  adminDiagnosticSchema,
  channelOrderLabels,
  canAdmin,
  diagnosticReasonLabels,
  diagnosticStageLabels,
  switchLabels,
  type AdminDiagnosticData,
  type DiagnosticReason,
} from '../lib/workspace'

const advice: Record<Exclude<DiagnosticReason, 'ok'>, string> = {
  invalid_key: '请用户核对客户端选中的工作空间密钥及启用状态，无需提供密钥原文。',
  access_denied: '核对访问来源、套餐接入方式和密钥使用范围。',
  invalid_request: '核对客户端请求地址、接口、模型和请求参数。',
  model_denied: '核对密钥与渠道允许的模型，使用别名时两处都需授权该别名。',
  model_missing: '检查模型规则和账号的模型目录，确认别名对应的实际模型可用。',
  binding: '检查原账号和模型映射。映射目标变更后请开启新对话。',
  key_limit: '查看该密钥的在途请求数和并发上限，等待已有请求结束。',
  channel_limit: '检查可用渠道的并发上限和当前负载，等待已有请求结束。',
  no_channel: '检查密钥允许的渠道、渠道开关和关联上游的启用状态。',
  no_account: '核对账号所属渠道、可用模型、质检和主备线路。',
  account_paused: '查看账号暂停原因和冷却状态，确认恢复条件后再启用。',
  pool_paused: '检查套餐号池的暂停原因及额度状态，确认可用后手动恢复。',
  unchecked: '请用户核对所选模型的质检结果和套餐入池状态。',
  outlet: '检查 ISP 线路最近一次出口复检结果、确认的 IP 和主备策略。',
  grant: '请用户查看账号授权状态，必要时通过官方流程重新授权。',
  network: '分别核对代理线路和上游可用性。仅凭连接异常无法确定故障位置。',
  upstream_auth: '请用户核对上游账号凭据、授权有效期及模型权限。',
  upstream_limit: '核对上游侧的速率限制和额度。单凭限流响应无法判断剩余额度。',
  plan_limit: '查看套餐及应用额度的来源和更新时间，按官方提示确认可用时间。',
  account_quota: '请用户核对该上游账号的用量和额度状态。不能根据错误推算余额或重置时间。',
  output_limit: '检查客户端设置的最大输出 Token 数和模型的输出限制。',
  content_filter: '上游报告内容过滤，请核对请求是否符合该服务的使用要求。',
  upstream_rejected: '核对请求参数、模型能力和上游支持的协议。',
  upstream_error: '查看同一时段的上游健康统计，确认是否有集中故障。',
  invalid_response: '检查渠道协议、模型能力与上游返回格式是否匹配。',
  incomplete: '核对输出长度限制和上游状态，确认已生成的内容后再决定下一步。',
  stream_interrupted: '检查客户端、代理和上游的连接稳定性。上游可能已处理请求，请勿自动重放。',
  timeout: '核对连接和生成耗时。上游可能仍在处理请求，请勿自动重放。',
  client_closed: '检查客户端是否取消请求、关闭连接或触发本地超时。',
  cancelled: '核对请求期间的账号授权、密钥、渠道或模型规则变更。',
  internal: '按请求编号和发生时间联系实例维护者，检查服务及存储状态。',
}

export function diagnosticDuration(ms: number | null) {
  return ms === null ? '—' : ms.toLocaleString('zh-CN') + ' ms'
}

export function diagnosticUpstream(id: string | null) {
  if (id === 'default') return '默认上游'
  if (id === 'chatgpt') return 'ChatGPT 套餐'
  return id ?? '—'
}

export function DiagnosticStatus({ reason, status }: { reason: DiagnosticReason; status: number }) {
  const ok = reason === 'ok'
  const Icon = ok ? CircleCheck : CircleX
  return (
    <span className={'diagnostic-status' + (ok ? '' : ' failed')}>
      <Icon size={14} aria-hidden="true" />
      <strong>{status}</strong>
      {diagnosticReasonLabels[reason]}
    </span>
  )
}

function Usage({
  item,
}: {
  item: Pick<AdminDiagnosticData, 'input' | 'output' | 'cached' | 'cacheInput'>
}) {
  return (
    <>
      <div>
        <dt>输入 / 输出 Token</dt>
        <dd>
          {item.input?.toLocaleString() ?? '—'} / {item.output?.toLocaleString() ?? '—'}
        </dd>
      </div>
      <div>
        <dt>缓存命中率</dt>
        <dd>
          {item.cached === null || item.cacheInput === null
            ? '—'
            : share(item.cached, item.cacheInput) +
              ' · ' +
              item.cached.toLocaleString() +
              ' / ' +
              item.cacheInput.toLocaleString()}
        </dd>
      </div>
    </>
  )
}

function Timeline({ data }: { data: AdminDiagnosticData }) {
  return (
    <section className="diagnostic-section">
      <div className="between">
        <h3>处理过程</h3>
        <small>自请求开始的累计耗时</small>
      </div>
      {data.steps.length ? (
        <ol className="diagnostic-timeline">
          {data.steps.map((step, index) => (
            <li key={index} data-stage={step.stage}>
              <span>
                {diagnosticStageLabels[step.stage]}
                {step.routing && (
                  <small>
                    {protocolNames[step.routing.protocol]} · 候选渠道 {step.routing.channels}{' '}
                    个，所选渠道有 {step.routing.accounts} 个候选账号
                    <br />
                    优先级 {step.routing.priority} · 权重 {step.routing.weight} ·{' '}
                    {channelOrderLabels[step.routing.order]}
                  </small>
                )}
                {step.stage === 'skipped' && (
                  <small>
                    {step.accountPrefix && '账号 ' + step.accountPrefix + ' · '}
                    {step.reason && diagnosticReasonLabels[step.reason]}
                  </small>
                )}
              </span>
              <span>{diagnosticDuration(step.ms)}</span>
            </li>
          ))}
        </ol>
      ) : (
        <small>没有可展示的处理步骤</small>
      )}
    </section>
  )
}

const outletNames = { primary: 'ISP 主线路', backup: 'ISP 备用线路', direct: '本机直连' }

function Attempts({ data }: { data: AdminDiagnosticData }) {
  return (
    <section className="diagnostic-section">
      <div className="between">
        <h3>
          账号尝试 <span className="badge count">{data.attemptCount} 次</span>
        </h3>
        {data.attemptCount > data.attempts.length && (
          <small>仅展示最近 {data.attempts.length} 次</small>
        )}
      </div>
      {!data.attempts.length && <small>未记录账号尝试</small>}
      {data.attempts.map((attempt) => (
        <article className="diagnostic-attempt" key={attempt.seq}>
          <div className="between">
            <strong>
              第 {attempt.seq} 次 · 账号 <code>{attempt.accountPrefix}</code>
            </strong>
            <DiagnosticStatus {...attempt} />
          </div>
          <dl className="diagnostic-facts">
            <div>
              <dt>上游</dt>
              <dd>{diagnosticUpstream(attempt.upstreamId)}</dd>
            </div>
            <div>
              <dt>实际模型</dt>
              <dd>{attempt.model}</dd>
            </div>
            <div>
              <dt>本次耗时 / 首字延迟</dt>
              <dd>
                {diagnosticDuration(attempt.duration)} / {diagnosticDuration(attempt.ttft)}
              </dd>
            </div>
            <div>
              <dt>调用出口</dt>
              <dd>{attempt.outlet ? outletNames[attempt.outlet] : '—'}</dd>
            </div>
            <div>
              <dt>上游健康统计</dt>
              <dd>{attempt.health ? '计入样本' : '未计入样本'}</dd>
            </div>
            {attempt.switchReason && (
              <div>
                <dt>切换到此账号的原因</dt>
                <dd>{switchLabels[attempt.switchReason]}</dd>
              </div>
            )}
            <Usage item={attempt} />
          </dl>
        </article>
      ))}
    </section>
  )
}

function RequestInfo({ data }: { data: AdminDiagnosticData }) {
  const {
    workspace: { user },
  } = useWorkspace()
  const scope =
    data.scope === 'chatgpt' ? 'ChatGPT 套餐' : data.scope === 'api' ? 'API Key' : '未识别'
  return (
    <>
      <section className="diagnostic-section">
        <div className="between">
          <DiagnosticStatus {...data} />
          <small>{adminTime(data.time)}</small>
        </div>
        {data.reason !== 'ok' && (
          <p className="note">
            <Info size={15} aria-hidden="true" />
            {advice[data.reason]}
          </p>
        )}
        <div className="diagnostic-number between">
          <code>{data.id}</code>
          <CopyButton value={data.id} className="small">
            复制请求编号
          </CopyButton>
        </div>
        <dl className="diagnostic-facts">
          <div>
            <dt>用户</dt>
            <dd>
              {data.userId && canAdmin(user, 'users') ? (
                <Link className="text-link" to={'/admin/users/' + data.userId}>
                  {data.email ?? data.userId.slice(0, 8)}
                </Link>
              ) : (
                (data.email ?? '未关联')
              )}
            </dd>
          </div>
          <div>
            <dt>类型 / 密钥编号前 8 位</dt>
            <dd>
              {scope} / {data.keyPrefix ?? '—'}
            </dd>
          </div>
          <div>
            <dt>来源</dt>
            <dd>
              {data.source === 'benchmark' ? '智商测试' : '网关'} ·{' '}
              {data.stream ? '流式' : '非流式'}
            </dd>
          </div>
          <div>
            <dt>接口</dt>
            <dd>{data.endpoint === 'other' ? '其他' : data.endpoint}</dd>
          </div>
          <div>
            <dt>渠道编号</dt>
            <dd>{data.channelId ?? '—'}</dd>
          </div>
          <div>
            <dt>上游</dt>
            <dd>{diagnosticUpstream(data.upstreamId)}</dd>
          </div>
          <div>
            <dt>客户端模型</dt>
            <dd>{data.model ?? '—'}</dd>
          </div>
          <div>
            <dt>实际模型</dt>
            <dd>{data.targetModel ?? '—'}</dd>
          </div>
          <div>
            <dt>总耗时</dt>
            <dd>{diagnosticDuration(data.duration)}</dd>
          </div>
          <div>
            <dt>首字延迟</dt>
            <dd>{diagnosticDuration(data.ttft)}</dd>
          </div>
          <Usage item={data} />
        </dl>
      </section>
      <Timeline data={data} />
      <Attempts data={data} />
    </>
  )
}

export function DiagnosticDetails({ requestId, close }: { requestId: string; close: () => void }) {
  const query = useAdminQuery('diagnostic', { requestId }, adminDiagnosticSchema)
  return (
    <Modal title="请求详情" onClose={close} size="drawer" className="diagnostic-drawer">
      <AdminState {...query} />
      {query.data && <RequestInfo data={query.data} />}
    </Modal>
  )
}
