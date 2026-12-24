import { useState } from 'react'
import { ChevronDown, ChevronUp, Search, Tag } from 'lucide-react'
import { reactions } from '../lib/releases'
import { useWorkspace } from '../components/Workspace'
import { Choices } from '../components/ui'
import mark from '../mark.svg'
import '../styles/extra.css'

const categories = ['All', 'Release', 'Feature', 'Improvement', 'Fix', 'Pre-release'] as const
type Category = (typeof categories)[number]
const releases = [
  {
    version: '0.2.0',
    title: '自托管工作空间、SOCKS5H 出口与 Responses 调度上线',
    tags: ['Release', 'Feature', 'Improvement'],
    summary: '支持 API Key 账号与个人本机 ChatGPT 套餐号池，分开管理授权、密钥与调用用量。',
    details: [
      '支持邀请和 CDK 注册、两步验证与修改密码。',
      '新增模型目录、接入质检、轮询调度、流式计量和每小时测试。',
      '导入客户端前可预览配置，工作空间密钥按需读取。',
      '个人 ChatGPT 可在模型质检后加入本机号池。使用套餐专用密钥通过 Models 和 Responses 接口调用。',
      'OS OAuth 步骤使用本机 Codex 独立授权，定期查询 Codex 额度与重置时间。',
    ],
  },
  {
    version: 'R47',
    title: 'Responses 与压缩请求体扩容至 128 MiB、免 CDK 邀请注册与账号订阅有效期显示上线',
    tags: ['Release', 'Feature', 'Improvement'],
    summary:
      '本次更新涉及大体积请求的处理、邀请注册和订阅信息的展示。用户可以分享自己的邀请链接，并在账号卡片上了解套餐到期时间。',
    details: [
      'Responses 请求体上限调整至 128 MiB。',
      '邀请入口支持分享链接和保存二维码。',
      '账号订阅有效期使用三种状态标识。',
    ],
  },
  {
    version: 'R46',
    title:
      '原生上下文压缩自动准入与极速收尾、手动暂停禁后台探针、额度秒开静默刷新与一键上号清理多余会话上线',
    tags: ['Release', 'Fix', 'Improvement'],
    summary: '优化多账号使用时的额度刷新与上下文压缩。暂停的账号停止参与后台探测。',
    details: ['优化上下文压缩的触发与收尾。', '一键接入流程清理多余会话。'],
  },
  {
    version: 'R41',
    title: '主对话与管理授权分开核验',
    tags: ['Improvement', 'Fix'],
    summary:
      '参考站通过 SharkCLI 处理对话推理，通过 OS OAuth 查询用量、使用额度重置券和管理图像权限。',
    details: [
      '已经完成绑定且身份一致的账号只失去管理授权时，保留原主授权与 ISP。对应模型需要再次通过质检才能恢复调度。',
      '管理授权失效期间，自动用券规则保留并暂停执行。上述规则描述参考站行为。',
    ],
  },
  {
    version: 'R38',
    title: '管理授权失效后的用量提示',
    tags: ['Improvement'],
    summary: '参考站在 OS 授权过期或被撤销时隐藏旧的额度比例，提醒用户重新授权。',
    details: ['额度未知与主授权失效分别显示。'],
  },
  {
    version: '0.1.0',
    title: '本地工作空间预览',
    tags: ['Pre-release', 'Feature'],
    summary: '工作台、演示线路、账号和密钥管理已连接到接入指南。',
    details: ['支持本地预览、终端切换和示例复制。', '记录与统计均为本地模拟，未连接真实推理服务。'],
  },
]
function Release({ release, latest }: { release: (typeof releases)[number]; latest: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const { workspace, perform } = useWorkspace()
  const [busy, setBusy] = useState(false)
  const { version, title, tags, summary, details } = release
  return (
    <article className="release">
      <div className="release-main">
        <div className="row between">
          <h2>
            {version} · {title}
          </h2>
          <button
            className="btn small"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? (
              <>
                收起详情
                <ChevronUp />
              </>
            ) : (
              <>
                展开详情
                <ChevronDown />
              </>
            )}
          </button>
        </div>
        <span className="badge green">{latest ? 'Latest' : tags[0]}</span>
        <div className="release-meta row wrap">
          <img src={mark} width="24" height="24" alt="" />
          <b>{version.startsWith('R') ? 'Private Pool · 参考站历史版本' : 'RouterAPI'}</b> <Tag />
          {version}
        </div>
        <p>{summary}</p>
        {expanded && (
          <ul>
            {details.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        )}
      </div>
      <div className="panel-foot">
        <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? '▾ 收起更新说明' : '▸ 查看完整更新说明'}{' '}
          <span className="badge">{version}</span>
        </button>
        <div className="row wrap">
          {reactions.map((r) => {
            const vote = workspace.reactions.find(
              (item) => item.version === version && item.reaction === r,
            )
            return (
              <button
                key={r}
                className="chip"
                aria-pressed={!!vote?.selected}
                disabled={busy}
                onClick={async () => {
                  setBusy(true)
                  await perform('releases/react', {
                    version,
                    reaction: r,
                    selected: !vote?.selected,
                  })
                  setBusy(false)
                }}
              >
                {r}
                {vote ? ' ' + vote.count : ''}
              </button>
            )
          })}
        </div>
      </div>
    </article>
  )
}

export function Changelog() {
  const [filter, setFilter] = useState<Category>('All')
  const [query, setQuery] = useState('')
  const shown = releases.filter(
    (r) =>
      (filter === 'All' || r.tags.includes(filter)) &&
      [r.version, r.title, r.summary, ...r.details]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  return (
    <div className="changelog page-sections">
      <div className="row between wrap">
        <h1 className="row">
          Changelog <span className="badge">{shown.length}</span>
        </h1>
        <label className="release-search">
          <Search />
          <input
            aria-label="查找更新"
            placeholder="Find a release / 搜索 R 版本或更新内容…"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      <p>RouterAPI 版本记录与参考站更新节选。R 系列仅为参考站历史记录。</p>
      <Choices label="版本类别" items={categories} value={filter} change={setFilter} />
      <div className="stack-lg">
        {shown.map((r) => (
          <Release key={r.version} release={r} latest={r === releases[0]} />
        ))}
        {!shown.length && (
          <div className="panel empty">
            <h3>没有匹配的版本</h3>
            <button
              className="btn"
              onClick={() => {
                setFilter('All')
                setQuery('')
              }}
            >
              重置筛选
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
