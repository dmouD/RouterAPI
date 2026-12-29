import { defaultUpstreamName, requireThat, type Config, type UpstreamConfig } from './config.ts'

export function upstreamOptions(config: Config): UpstreamConfig[] {
  return [
    { id: 'default', name: defaultUpstreamName, url: config.upstream },
    ...(config.upstreams ?? []),
  ]
}

export function upstreamUrl(config: Config, id: string): string {
  if (id === 'default') return config.upstream
  const upstream = config.upstreams?.find((option) => option.id === id)
  requireThat(upstream, 409, '渠道对应的上游未配置，请联系管理员')
  return upstream.url
}
