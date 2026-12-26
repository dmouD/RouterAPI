import nodemailer from 'nodemailer'
import { Problem, type SmtpConfig } from './config.ts'

export type MailAttachment = {
  filename: string
  content: Buffer
  contentType: string
  cid: string
  contentDisposition: 'inline'
}

export type MailMessage = {
  to: string
  subject: string
  text: string
  html?: string
  attachments?: MailAttachment[]
}

export interface MailSender {
  readonly enabled: boolean
  send(message: MailMessage): Promise<void>
}

export function createMailer(config?: SmtpConfig): MailSender {
  if (!config || !config.enabled) {
    return {
      enabled: false,
      async send() {
        throw new Problem(503, '当前实例未启用 SMTP 邮件服务')
      },
    }
  }
  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.encryption === 'ssl',
    ...(config.encryption === 'starttls' ? { requireTLS: true } : {}),
    ...(config.encryption === 'none' ? { ignoreTLS: true } : {}),
    ...(config.username || config.password
      ? { auth: { user: config.username, pass: config.password } }
      : {}),
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    tls: {
      rejectUnauthorized: true,
    },
  })
  const from = config.displayName
    ? `"${config.displayName.replace(/["\\\r\n]/g, '')}" <${config.fromAddress}>`
    : config.fromAddress

  return {
    enabled: true,
    async send(message) {
      try {
        await transport.sendMail({
          from,
          to: message.to,
          subject: message.subject,
          text: message.text,
          ...(message.html ? { html: message.html } : {}),
          ...(message.attachments?.length ? { attachments: message.attachments } : {}),
        })
      } catch {
        throw new Problem(502, '邮件发送失败，请检查 SMTP 服务器地址、端口、加密方式和认证信息')
      }
    },
  }
}
