import { mailIcons, type MailIconName } from './mail-assets.ts'
import type { MailAttachment } from './mail.ts'

export type RenderedEmail = {
  subject: string
  text: string
  html: string
  attachments: MailAttachment[]
}

// 1:1 对齐 RouterAPI B2 Demo（Linear 主题）配色与 crisp 图标：
// - 保留 Linear 标志紫蓝 #6e78d5 与语义底托色，加入 RouterAPI 官方几何标与 Lucide 线性图标（CID 内联 PNG）
// - 无顶部彩色装饰条、无 eyebrow/kicker、无冗余嵌套阴影卡片
const palette = {
  light: {
    bg: '#f7f7fa',
    card: '#ffffff',
    border: '#e6e7ee',
    divider: '#eceef4',
    fg: '#1b1b1b',
    body: '#4f525c',
    muted: '#71737a',
    primary: '#6e78d5',
    primaryText: '#515bc0',
    primarySoft: '#f2f3fc',
    primaryBorder: '#daddf5',
    ok: '#02755c',
    okSoft: '#eef8f4',
    okBorder: '#cde7dd',
    warn: '#995308',
    warnSoft: '#fcf5ed',
    warnBorder: '#edd9c3',
  },
  dark: {
    bg: '#101011',
    card: '#17181a',
    border: '#24252a',
    fg: '#e3e4e6',
    body: '#b6b7bc',
    muted: '#9b9ca2',
    primary: '#8a93e6',
    primarySoft: '#1c1e2a',
    primaryBorder: '#2d314a',
    ok: '#00ab87',
    okSoft: '#13221d',
    okBorder: '#224036',
    warn: '#ffb45c',
    warnSoft: '#241b12',
    warnBorder: '#43301c',
  },
} as const

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function iconAttachment(name: MailIconName): MailAttachment {
  return {
    filename: `ra-${name}.png`,
    content: Buffer.from(mailIcons[name], 'base64'),
    contentType: 'image/png',
    cid: `ra-${name}`,
    contentDisposition: 'inline',
  }
}

function layout(options: {
  title: string
  subtitle: string
  preheader: string
  icon: 'mail' | 'shield' | 'check'
  tone: 'primary' | 'warn' | 'ok'
  bodyHtml: string
  footNote: string
  brandName?: string
}): string {
  const brand = escapeHtml(options.brandName || 'RouterAPI')
  const l = palette.light
  const d = palette.dark
  const iconBg =
    options.tone === 'warn' ? l.warnSoft : options.tone === 'ok' ? l.okSoft : l.primarySoft
  const iconBorder =
    options.tone === 'warn' ? l.warnBorder : options.tone === 'ok' ? l.okBorder : l.primaryBorder
  const iconDarkClass =
    options.tone === 'warn'
      ? 'ra-tone-warn'
      : options.tone === 'ok'
        ? 'ra-tone-ok'
        : 'ra-tone-primary'
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(options.title)}</title>
<style>
  @media (prefers-color-scheme: dark) {
    .ra-bg { background-color: ${d.bg} !important; }
    .ra-card { background-color: ${d.card} !important; border-color: ${d.border} !important; }
    .ra-fg { color: ${d.fg} !important; }
    .ra-body { color: ${d.body} !important; }
    .ra-muted { color: ${d.muted} !important; }
    .ra-line { border-color: ${d.border} !important; }
    .ra-primary-text { color: ${d.primary} !important; }
    .ra-ok { color: ${d.ok} !important; }
    .ra-warn { color: ${d.warn} !important; }
    .ra-dot-ok { background-color: ${d.ok} !important; }
    .ra-tone-primary { background-color: ${d.primarySoft} !important; border-color: ${d.primaryBorder} !important; }
    .ra-tone-warn { background-color: ${d.warnSoft} !important; border-color: ${d.warnBorder} !important; }
    .ra-tone-ok { background-color: ${d.okSoft} !important; border-color: ${d.okBorder} !important; }
  }
</style>
</head>
<body class="ra-bg" style="margin:0;padding:0;background-color:${l.bg};color:${l.fg};font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(options.preheader)}</div>
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" class="ra-bg" style="background-color:${l.bg};width:100%;margin:0;padding:40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:520px;width:100%;">
          <tr>
            <td style="padding:0 2px 18px 2px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="vertical-align:middle;padding-right:10px;">
                    <img src="cid:ra-logo" width="24" height="24" alt="${brand}" style="display:block;border:0;outline:none;width:24px;height:24px;">
                  </td>
                  <td style="vertical-align:middle;">
                    <span class="ra-fg" style="font-size:15.5px;font-weight:660;letter-spacing:-0.03em;color:${l.fg};">${brand}</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td class="ra-card" style="background-color:${l.card};border:1px solid ${l.border};border-radius:12px;padding:30px 30px 24px 30px;box-shadow:0 1px 2px rgba(27,27,27,0.03);">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-bottom:20px;">
                <tr>
                  <td width="40" valign="top" style="padding-right:14px;">
                    <div class="${iconDarkClass}" style="width:40px;height:40px;border-radius:9px;background-color:${iconBg};border:1px solid ${iconBorder};text-align:center;line-height:40px;">
                      <img src="cid:ra-${options.icon}" width="20" height="20" alt="" style="display:inline-block;vertical-align:middle;border:0;outline:none;width:20px;height:20px;">
                    </div>
                  </td>
                  <td valign="middle">
                    <h1 class="ra-fg" style="margin:0;font-size:20px;line-height:1.3;font-weight:650;letter-spacing:-0.025em;color:${l.fg};">${escapeHtml(options.title)}</h1>
                    <p class="ra-muted" style="margin:4px 0 0 0;font-size:13px;line-height:1.45;color:${l.muted};">${escapeHtml(options.subtitle)}</p>
                  </td>
                </tr>
              </table>
              ${options.bodyHtml}
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:26px;">
                <tr>
                  <td class="ra-line" style="border-top:1px solid ${l.divider};padding-top:16px;">
                    <p class="ra-muted" style="margin:0;font-size:12.5px;line-height:1.65;color:${l.muted};">${escapeHtml(options.footNote)}</p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 2px 0 2px;">
              <p class="ra-muted" style="margin:0;font-size:12px;line-height:1.6;color:${l.muted};">此邮件由 ${brand} 实例自动发送，请勿直接回复。请核对工作空间域名，切勿向他人泄露验证码。</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`
}

function codeBlock(code: string, expiresMinutes: number, tone: 'primary' | 'warn'): string {
  const safeCode = escapeHtml(code)
  const l = palette.light
  const bg = tone === 'warn' ? l.warnSoft : l.primarySoft
  const border = tone === 'warn' ? l.warnBorder : l.primaryBorder
  const textClass = tone === 'warn' ? 'ra-warn' : 'ra-primary-text'
  const hintColor = tone === 'warn' ? l.warn : l.primaryText
  const darkClass = tone === 'warn' ? 'ra-tone-warn' : 'ra-tone-primary'
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:22px 0 20px 0;">
    <tr>
      <td class="${darkClass}" align="center" style="background-color:${bg};border:1px solid ${border};border-radius:9px;padding:20px 16px;">
        <div class="ra-fg" style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace;font-size:30px;line-height:1.25;font-weight:700;letter-spacing:0.26em;text-indent:0.26em;color:${l.fg};font-variant-numeric:tabular-nums;">${safeCode}</div>
        <div class="${textClass}" style="margin-top:8px;font-size:12px;font-weight:500;line-height:1.4;color:${hintColor};">有效期 ${expiresMinutes} 分钟 · 仅限单次使用</div>
      </td>
    </tr>
  </table>`
}

export function renderRegisterCodeEmail(options: {
  code: string
  email: string
  brandName?: string
  expiresMinutes?: number
}): RenderedEmail {
  const brand = options.brandName || 'RouterAPI'
  const minutes = options.expiresMinutes ?? 10
  const l = palette.light
  const subject = `${brand} 注册邮箱验证码`
  const text = `你正在注册 ${brand} 工作空间（${options.email}）。\n\n你的验证码是：${options.code}\n\n验证码 ${minutes} 分钟内有效，仅限单次使用。如非本人操作，请忽略此邮件。`
  const bodyHtml = `
    <p class="ra-body" style="margin:0;font-size:14px;line-height:1.7;color:${l.body};">
      你正在为 <strong class="ra-fg" style="color:${l.fg};font-weight:600;">${escapeHtml(options.email)}</strong> 创建独立工作空间。请在注册页填入下方 6 位验证码：
    </p>
    ${codeBlock(options.code, minutes, 'primary')}
    <p class="ra-body" style="margin:0;font-size:13.5px;line-height:1.7;color:${l.body};">
      验证完成后即可管理专属 ISP 出口、上游账号与工作空间密钥。
    </p>`
  return {
    subject,
    text,
    html: layout({
      title: '验证你的注册邮箱',
      subtitle: '完成新工作空间的邮箱归属校验',
      preheader: `你的 ${brand} 注册验证码是 ${options.code}，${minutes} 分钟内有效。`,
      icon: 'mail',
      tone: 'primary',
      bodyHtml,
      footNote: '如非本人发起本次注册，无需任何操作，此验证码将在过期后自动失效。',
      brandName: brand,
    }),
    attachments: [iconAttachment('logo'), iconAttachment('mail')],
  }
}

export function renderResetPasswordEmail(options: {
  code: string
  email: string
  brandName?: string
  expiresMinutes?: number
}): RenderedEmail {
  const brand = options.brandName || 'RouterAPI'
  const minutes = options.expiresMinutes ?? 10
  const l = palette.light
  const subject = `${brand} 密码重置验证码`
  const text = `你正在重置 ${brand}（${options.email}）的登录密码。\n\n你的验证码是：${options.code}\n\n验证码 ${minutes} 分钟内有效。重置成功后，所有已登录设备将立即退出。如非本人操作，请忽略此邮件。`
  const bodyHtml = `
    <p class="ra-body" style="margin:0;font-size:14px;line-height:1.7;color:${l.body};">
      我们收到了 <strong class="ra-fg" style="color:${l.fg};font-weight:600;">${escapeHtml(options.email)}</strong> 的密码重置请求。请输入下方 6 位验证码并设置新密码：
    </p>
    ${codeBlock(options.code, minutes, 'warn')}
    <p class="ra-body" style="margin:0;font-size:13.5px;line-height:1.7;color:${l.body};">
      <strong class="ra-warn" style="color:${l.warn};font-weight:600;">重置后会立即退出所有已登录设备</strong>，需使用新密码重新登录。
    </p>`
  return {
    subject,
    text,
    html: layout({
      title: '重置登录密码',
      subtitle: '请核对账号并确认是否为本人操作',
      preheader: `你的 ${brand} 密码重置验证码是 ${options.code}，${minutes} 分钟内有效。`,
      icon: 'shield',
      tone: 'warn',
      bodyHtml,
      footNote: '如非本人发起重置，请勿转发验证码，并建议尽快登录后更新密码与开启两步验证。',
      brandName: brand,
    }),
    attachments: [iconAttachment('logo'), iconAttachment('shield')],
  }
}

export function renderSmtpTestEmail(options: {
  recipient: string
  host?: string
  port?: number
  encryption?: string
  sentAt?: string
  brandName?: string
}): RenderedEmail {
  const brand = options.brandName || 'RouterAPI'
  const l = palette.light
  const timestamp = options.sentAt || new Date().toLocaleString('zh-CN', { hour12: false })
  const subject = `${brand} SMTP 发信配置测试`
  const rows: [string, string][] = [
    ['收件邮箱', options.recipient],
    ...(options.host
      ? [['SMTP 服务器', `${options.host}:${options.port ?? ''}`] as [string, string]]
      : []),
    ...(options.encryption
      ? [['加密方式', options.encryption.toUpperCase()] as [string, string]]
      : []),
    ['发送时间', timestamp],
  ]
  const text = `这是一封来自 ${brand} 的 SMTP 测试邮件。\n\n收到此邮件说明当前发信配置正常工作。\n\n${rows.map(([k, v]) => `${k}：${v}`).join('\n')}`
  const rowsHtml = rows
    .map(
      ([label, value]) => `
      <tr>
        <td class="ra-muted ra-line" style="padding:12px 0;font-size:13px;color:${l.muted};border-top:1px solid ${l.divider};width:104px;">${escapeHtml(label)}</td>
        <td class="ra-fg ra-line" align="right" style="padding:12px 0;font-size:13px;font-weight:500;color:${l.fg};font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-variant-numeric:tabular-nums;border-top:1px solid ${l.divider};">${escapeHtml(value)}</td>
      </tr>`,
    )
    .join('')
  const bodyHtml = `
    <p class="ra-body" style="margin:0 0 20px 0;font-size:14px;line-height:1.7;color:${l.body};">
      收到此邮件说明当前实例的 SMTP 发信通道工作正常，注册邮箱验证码与密码重置邮件均可正常送达。
    </p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
      <tr>
        <td class="ra-muted ra-line" style="padding:12px 0;font-size:13px;color:${l.muted};border-top:1px solid ${l.divider};width:104px;">通道状态</td>
        <td class="ra-ok ra-line" align="right" style="padding:12px 0;font-size:13px;font-weight:600;color:${l.ok};border-top:1px solid ${l.divider};"><span class="ra-dot-ok" style="display:inline-block;width:7px;height:7px;border-radius:50%;background-color:${l.ok};margin-right:7px;vertical-align:middle;"></span><span style="vertical-align:middle;">正常</span></td>
      </tr>
      ${rowsHtml}
    </table>`
  return {
    subject,
    text,
    html: layout({
      title: 'SMTP 发信配置测试',
      subtitle: '管理员发起的发信通道连通性检查',
      preheader: `${brand} SMTP 发信测试已成功送达。`,
      icon: 'check',
      tone: 'ok',
      bodyHtml,
      footNote: '此邮件仅展示脱敏的通道摘要，不包含 SMTP 密码、授权码或工作空间密钥。',
      brandName: brand,
    }),
    attachments: [iconAttachment('logo'), iconAttachment('check')],
  }
}
