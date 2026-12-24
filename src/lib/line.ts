export function validAddress(host: string, port: string) {
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) return false
  if (!host || host.length > 253) return false
  if (/^[\d.]+$/.test(host)) {
    const parts = host.split('.')
    return parts.length === 4 && parts.every((s) => /^\d{1,3}$/.test(s) && Number(s) <= 255)
  }
  return host.split('.').every((s) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i.test(s))
}

export function parseLine(input: string) {
  const raw = input.trim()
  if (!raw) return null
  try {
    if (/^socks5h?:\/\//i.test(raw)) {
      const url = new URL(raw)
      if (
        url.search ||
        url.hash ||
        !['', '/'].includes(url.pathname) ||
        !validAddress(url.hostname, url.port)
      )
        return null
      return {
        host: url.hostname,
        port: url.port,
        username: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
      }
    }
    const [host, port, username = '', ...parts] = raw.split(':')
    if (!validAddress(host, port)) return null
    return { host, port, username, password: parts.join(':') }
  } catch {
    return null
  }
}
