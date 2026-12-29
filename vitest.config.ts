import { availableParallelism } from 'node:os'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/{unit,integration}/**/*.test.ts'],
    // Windows 同时启动大量隔离进程、生成 TLS 证书和计算密码哈希容易挤占短用例的运行时间。
    ...(process.platform === 'win32' ? { maxWorkers: Math.min(4, availableParallelism()) } : {}),
  },
})
