import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { staticFiles } from './static.ts'
import { router } from './app.ts'
import { settings } from './config.ts'

if (!existsSync('dist/index.html')) throw Error('请先运行 npm run build')
const port = Number(process.env.PORT || 5173)
if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('请检查 PORT 端口')
const app = router(settings())
const files = staticFiles()
const server = createServer((req, res) => {
  void app.handle(req, res, () => files(req, res))
})
server.once('close', () => void app.close())
server.listen(port, '127.0.0.1', () => {
  const address = server.address()
  if (address && typeof address !== 'string')
    console.log('RouterAPI http://127.0.0.1:' + address.port)
})
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close())
