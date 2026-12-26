import { useState } from 'react'
import { ChevronDown, Search, Tag } from 'lucide-react'
import { reactions } from '../lib/releases'
import { useWorkspace } from '../components/Workspace'
import { Choices, Empty, PageTitle } from '../components/ui'
import '../styles/extra.css'

const categories = ['All', 'Release', 'Feature', 'Improvement', 'Fix', 'Pre-release'] as const
type Category = (typeof categories)[number]
const releases = [
  {
    version: '0.3.0',
    title: '全站 UI 与多主题外观系统升级、多协议代理三模式、SMTP 邮件与 Compose 部署上线',
    tags: ['Release', 'Feature', 'Improvement', 'Fix'],
    summary:
      '全面重构工作空间视觉与交互（默认 Linear 主题，内置 8 套明暗配色），新增 Hysteria2 / VLESS / Trojan / AnyTLS 多协议代理与三种出站模式、SMTP 注册/重置邮件及 Docker Compose Sidecar 部署支持。',
    details: [
      '外观与主题系统：内置 8 套明暗主题（Linear 默认、Shadcn Default、Vercel、Supabase、Claude、Amber Minimal、Sage Green、Japan Blues），支持跟随系统/亮色/暗色、界面密度（舒适/紧凑）与减少动态效果；偏好保存在本机并跨标签页同步，兼容迁移旧主题设置。',
      '全局外壳与共享组件：侧栏改为 216px 分组导航、68px 图标折叠栏与移动端抽屉，顶栏改为 53px 吸顶栏并新增外观弹窗；用户菜单收纳操作引导、系统公告与退出；升级 PageTitle、带滑动指示器的分段标签 Choices、可搜索与键盘导航的自定义 Select，以及宽屏/右侧抽屉 Modal。',
      '全站业务页面改版：工作台（无框 hero 与横向就绪步骤）、我的 ISP（监控行列表、三模式切换标签与检测/保存抽屉）、我的号池与账号详情抽屉、个人设置（左侧分组与外观面板）、ChatGPT 套餐与三步授权弹窗、API 密钥、使用记录、接入指南、智商测试、邀请注册、登录页双列主题插画、教程与更新日志统一对齐扁平版式；Logo 与插画随主题变量自适应着色，移除多余装饰渐变与悬停浮起。',
      '多协议代理三模式：在原有 SOCKS5H 直连（模式 1）基础上，新增本地托管 sing-box / mihomo 核心（模式 2）与外置 Sidecar / 共享配置热重载核心（模式 3）；支持 Hysteria2（含端口跳跃、salamander 混淆、pinSHA256）、VLESS（TLS / REALITY / WS / gRPC / HTTPUpgrade / XHTTP）、Trojan 与 AnyTLS 分享链接解析并自动切换对应标签页；默认禁止直连回退与 insecure 跳过校验。',
      'SMTP 邮件收发与配置加载：支持通过 config.toml / config.json（或 ROUTER_CONFIG_FILE）与 ROUTER_SMTP_* 环境变量配置（环境变量优先）；启用后普通注册强制校验 6 位邮箱验证码（首任管理员初始化免验证），新增忘记密码重置（重置后注销全部旧会话）与管理员 SMTP 测试发信；邮件采用 Linear 配色、暗黑模式与内联 CID 图标模板。',
      '部署与运维模板：新增 Dockerfile、docker compose 基础版与 --profile proxy 增强版 Sidecar（共享本机回环网络命名空间，无默认弱令牌）、.env.example 全中文注释模板、systemd 服务单元模板与带 SHA-256 校验的核心安装脚本 install-proxy-core.sh。',
      '历史问题修复：修复远程 ChatGPT 个人套餐粘贴回调及 Codex 管理授权/额度同步未跟进同源 /success 跳转或未走绑定 ISP 桥接的问题；修复 Firefox 同源登录校验、无 Content-Type 流式响应与客户端字段兼容问题；修复旧版样式规则泄漏影响邀请页的问题。',
    ],
  },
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
      <details open={expanded}>
        <summary
          onClick={(e) => {
            e.preventDefault()
            setExpanded(!expanded)
          }}
        >
          <span>{version}</span>
          <b>{title}</b>
          <ChevronDown size={16} aria-hidden="true" />
        </summary>
        <p>{summary}</p>
        <div className="release-tags row wrap">
          {latest && <span className="badge">Latest</span>}
          {tags.map((t) => (
            <span className="badge" key={t}>
              {t}
            </span>
          ))}
        </div>
        <ul>
          {details.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
        <div className="row wrap reactions">
          {reactions.map((r) => {
            const vote = workspace.reactions.find(
              (item) => item.version === version && item.reaction === r,
            )
            return (
              <button
                type="button"
                key={r}
                className="bare small"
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
      </details>
      <div className="release-foot">
        <button
          type="button"
          className="btn bare small"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? '收起详情' : '展开详情'}
        </button>
        <small>{version.startsWith('R') ? 'Private Pool · 参考站历史版本' : 'RouterAPI'}</small>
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
    <div className="changelog-page stack">
      <PageTitle title="更新日志">
        <div className="searchbox">
          <Search size={15} />
          <input
            aria-label="查找更新"
            placeholder="搜索版本或更新内容…"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </PageTitle>
      <div className="changelog-tabs">
        <Choices
          label="版本类别"
          items={categories}
          value={filter}
          change={setFilter}
          variant="under"
        />
      </div>
      {shown.length > 0 ? (
        <section className="timeline">
          {shown.map((r) => (
            <Release key={r.version} release={r} latest={r === releases[0]} />
          ))}
        </section>
      ) : (
        <Empty
          icon={Tag}
          title="没有匹配的版本"
          action={
            <button
              type="button"
              className="btn small"
              onClick={() => {
                setFilter('All')
                setQuery('')
              }}
            >
              重置筛选
            </button>
          }
        />
      )}
    </div>
  )
}
