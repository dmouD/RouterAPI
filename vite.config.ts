import { defineConfig, type Plugin, type ViteDevServer, type PreviewServer } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { router } from './server/app.ts'
import { settings } from './server/config.ts'

const resolve = (path: string) => fileURLToPath(new URL(path, import.meta.url))
function configure(server: ViteDevServer | PreviewServer) {
  const app = router(settings())
  server.middlewares.use(app.handle)
  server.httpServer?.once('close', () => void app.close())
}
const service: Plugin = {
  name: 'routerapi',
  configureServer: configure,
  configurePreviewServer: configure,
}

export default defineConfig({
  root: resolve('./src'),
  publicDir: false,
  plugins: [service, react()],
  server: {
    host: '127.0.0.1',
    fs: {
      strict: true,
      allow: [resolve('./src'), resolve('./node_modules')],
      deny: [
        '.env',
        '.env.*',
        '**/*.{crt,pem,key,db,db-wal,db-shm}',
        '**/.git/**',
        '**/.routerapi/**',
        '**/codex-sessions/**',
        '**/auth.json',
        '**/*.md',
      ],
    },
  },
  preview: { host: '127.0.0.1' },
  build: { outDir: resolve('./dist'), emptyOutDir: true },
})
