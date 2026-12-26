import { existsSync, readFileSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import { z } from 'zod'

export const smtpEncryptions = ['ssl', 'starttls', 'none'] as const
export type SmtpEncryption = (typeof smtpEncryptions)[number]

export const smtpFileSchema = z.object({
  enabled: z.boolean().optional(),
  username: z.string().trim().max(254).optional(),
  from_address: z.string().trim().max(254).optional(),
  password: z.string().max(512).optional(),
  display_name: z.string().trim().max(120).optional(),
  smtp_host: z.string().trim().max(253).optional(),
  smtp_port: z.number().int().min(1).max(65535).optional(),
  encryption: z.enum(smtpEncryptions).optional(),
})

export type SmtpRawConfig = z.infer<typeof smtpFileSchema>

function unquoteTomlString(raw: string): string {
  const s = raw.trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    const inner = s.slice(1, -1)
    return s.startsWith('"')
      ? inner
          .replace(/\\"/g, '"')
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, '\r')
          .replace(/\\t/g, '\t')
          .replace(/\\\\/g, '\\')
      : inner
  }
  return s
}

function stripInlineComment(raw: string): string {
  let quote: '"' | "'" | null = null
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (quote) {
      if (quote === '"' && ch === '\\') i++
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '#') return raw.slice(0, i).trim()
  }
  return raw.trim()
}

// 轻量解析扁平或 [smtp] 分区下的 TOML 键值（避免为简单配置引入额外 TOML 依赖）。
export function parseSmtpToml(text: string): SmtpRawConfig {
  const data: Record<string, unknown> = {}
  let section = ''
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const sec = /^\[([a-zA-Z0-9_.-]+)\]$/.exec(line)
    if (sec) {
      section = sec[1].toLowerCase()
      continue
    }
    if (section && section !== 'smtp') continue
    const eq = line.indexOf('=')
    if (eq === -1) continue
    const key = line.slice(0, eq).trim()
    const valueText = stripInlineComment(line.slice(eq + 1))
    if (key === 'enabled') {
      if (valueText === 'true' || valueText === 'false') data[key] = valueText === 'true'
      else data[key] = valueText
    } else if (key === 'smtp_port') {
      data[key] = /^\d+$/.test(valueText) ? Number(valueText) : valueText
    } else {
      data[key] = unquoteTomlString(valueText)
    }
  }
  return smtpFileSchema.parse(data)
}

export function loadSmtpConfigFile(directory: string, explicitPath?: string): SmtpRawConfig {
  const candidates = explicitPath
    ? [resolve(explicitPath)]
    : [resolve(directory, 'config.toml'), resolve(directory, 'config.json')]
  const target = candidates.find((p) => existsSync(p))
  if (!target) {
    if (explicitPath) throw Error('指定的 ROUTER_CONFIG_FILE 不存在：' + explicitPath)
    return {}
  }
  const content = readFileSync(target, 'utf8')
  const ext = extname(target).toLowerCase()
  if (ext === '.json') {
    const parsed = JSON.parse(content) as Record<string, unknown>
    const section =
      parsed && typeof parsed.smtp === 'object' && parsed.smtp !== null
        ? (parsed.smtp as Record<string, unknown>)
        : parsed
    return smtpFileSchema.parse(section)
  }
  return parseSmtpToml(content)
}
