import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { staticFiles } from './static.ts'
import { router } from './app.ts'
import { settings } from './config.ts'

if (!existsSync('dist/index.html')) throw Error('请先运行 npm run build')
const port = Number(process.env.PORT || 5173)
if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('请检查 PORT 端口')
const config = settings()
const app = router(config)
const files = staticFiles()
const server = createServer((req, res) => {
  void app.handle(req, res, () => files(req, res))
})
server.once('close', () => void app.close())
server.listen(port, config.host, () => {
  const address = server.address()
  if (address && typeof address !== 'string') {
    const display = address.address.includes(':') ? `[${address.address}]` : address.address
    console.log('RouterAPI http://' + display + ':' + address.port)
    if (config.origin?.startsWith('http://') || config.allowInsecureHttp) {
      console.warn(
        '警告：已启用 ROUTER_ALLOW_INSECURE_HTTP=1。明文 HTTP 仅建议在可信私网（如 Tailscale/WireGuard）使用，公网裸连存在凭据与回调被窃听风险。',
      )
    }
    if (config.allowRemotePlan) {
      console.log('RouterAPI 已启用远程 ChatGPT 个人套餐模式（ROUTER_ALLOW_REMOTE_PLAN=1）')
    }
  }
})
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close())
