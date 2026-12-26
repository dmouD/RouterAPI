export type AppearanceMode = 'system' | 'light' | 'dark'
export type AppearanceDensity = 'comfortable' | 'compact'
export type AppearanceMotion = 'standard' | 'reduced'

export interface AppearancePrefs {
  theme: number
  mode: AppearanceMode
  density: AppearanceDensity
  motion: AppearanceMotion
}

export interface ThemePreset {
  key: string
  name: string
  light: Record<string, string>
  dark: Record<string, string>
}

export const appearanceStorageKey = 'routerapi.appearance'
export const linearThemeIndex = 2
export const defaultAppearance: AppearancePrefs = {
  theme: linearThemeIndex,
  mode: 'system',
  density: 'comfortable',
  motion: 'standard',
}
export const appearanceThemes: readonly ThemePreset[] = [
  {
    key: 'default',
    name: 'Shadcn Default',
    light: {
      background: 'oklch(1 0 0)',
      foreground: 'oklch(0.145 0 0)',
      card: 'oklch(1 0 0)',
      sidebar: 'oklch(0.985 0 0)',
      primary: 'oklch(0.205 0 0)',
      border: 'oklch(0.922 0 0)',
      'primary-foreground': 'oklch(0.985 0 0)',
    },
    dark: {
      background: 'oklch(0.145 0 0)',
      foreground: 'oklch(0.985 0 0)',
      card: 'oklch(0.205 0 0)',
      sidebar: 'oklch(0.205 0 0)',
      primary: 'oklch(0.922 0 0)',
      border: 'oklch(1 0 0 / 10%)',
      'primary-foreground': 'oklch(0.205 0 0)',
    },
  },
  {
    key: 'vercel',
    name: 'Vercel',
    light: {
      background: 'oklch(0.99 0 0)',
      foreground: 'oklch(0 0 0)',
      card: 'oklch(1 0 0)',
      sidebar: 'oklch(0.99 0 0)',
      primary: 'oklch(0 0 0)',
      border: 'oklch(0.92 0 0)',
      'primary-foreground': 'oklch(1 0 0)',
    },
    dark: {
      background: 'oklch(0 0 0)',
      foreground: 'oklch(1 0 0)',
      card: 'oklch(0.14 0 0)',
      sidebar: 'oklch(0.18 0 0)',
      primary: 'oklch(1 0 0)',
      border: 'oklch(0.26 0 0)',
      'primary-foreground': 'oklch(0 0 0)',
    },
  },
  {
    key: 'linear',
    name: 'Linear',
    light: {
      background: 'oklch(0.9881 0.0000 0.0000)',
      foreground: 'oklch(0.2221 0.0000 0.0000)',
      card: 'oklch(1.0000 0.0000 0.0000)',
      sidebar: 'oklch(0.9881 0.0000 0.0000)',
      primary: 'oklch(0.6076 0.1404 276.7418)',
      border: 'oklch(0.9310 0.0000 0.0000)',
      'primary-foreground': 'oklch(1.0000 0.0000 0.0000)',
    },
    dark: {
      background: 'oklch(0.1735 0.0020 286.1848)',
      foreground: 'oklch(0.9187 0.0029 264.5414)',
      card: 'oklch(0.2088 0.0042 264.4766)',
      sidebar: 'oklch(0.1390 0.0029 246.2561)',
      primary: 'oklch(0.9249 0.0000 0.0000)',
      border: 'oklch(0.2655 0.0094 276.7468)',
      'primary-foreground': 'oklch(0.0000 0.0000 0.0000)',
    },
  },
  {
    key: 'supabase',
    name: 'Supabase',
    light: {
      background: 'oklch(0.99 0 0)',
      foreground: 'oklch(0.20 0 0)',
      card: 'oklch(0.99 0 0)',
      sidebar: 'oklch(0.99 0 0)',
      primary: 'oklch(0.83 0.13 160.91)',
      border: 'oklch(0.90 0 0)',
      'primary-foreground': 'oklch(0.26 0.01 166.46)',
    },
    dark: {
      background: 'oklch(0.18 0 0)',
      foreground: 'oklch(0.93 0.01 255.51)',
      card: 'oklch(0.20 0 0)',
      sidebar: 'oklch(0.18 0 0)',
      primary: 'oklch(0.44 0.10 156.76)',
      border: 'oklch(0.28 0 0)',
      'primary-foreground': 'oklch(0.92 0.01 167.16)',
    },
  },
  {
    key: 'claude',
    name: 'Claude',
    light: {
      background: 'oklch(0.98 0.01 95.10)',
      foreground: 'oklch(0.34 0.03 95.72)',
      card: 'oklch(0.99 0 0)',
      sidebar: 'oklch(0.97 0.01 98.88)',
      primary: 'oklch(0.62 0.14 39.04)',
      border: 'oklch(0.88 0.01 97.36)',
      'primary-foreground': 'oklch(1.00 0 0)',
    },
    dark: {
      background: 'oklch(0.27 0.00 106.64)',
      foreground: 'oklch(0.81 0.01 93.01)',
      card: 'oklch(0.27 0.00 106.64)',
      sidebar: 'oklch(0.24 0.00 67.71)',
      primary: 'oklch(0.67 0.13 38.76)',
      border: 'oklch(0.36 0.01 106.89)',
      'primary-foreground': 'oklch(1.00 0 0)',
    },
  },
  {
    key: 'amber-minimal',
    name: 'Amber Minimal',
    light: {
      background: 'oklch(1.00 0 0)',
      foreground: 'oklch(0.27 0 0)',
      card: 'oklch(1.00 0 0)',
      sidebar: 'oklch(0.98 0.00 247.84)',
      primary: 'oklch(0.77 0.16 70.08)',
      border: 'oklch(0.93 0.01 264.53)',
      'primary-foreground': 'oklch(0 0 0)',
    },
    dark: {
      background: 'oklch(0.20 0 0)',
      foreground: 'oklch(0.92 0 0)',
      card: 'oklch(0.27 0 0)',
      sidebar: 'oklch(0.17 0 0)',
      primary: 'oklch(0.77 0.16 70.08)',
      border: 'oklch(0.37 0 0)',
      'primary-foreground': 'oklch(0 0 0)',
    },
  },
  {
    key: 'sage-green',
    name: 'Sage Green',
    light: {
      background: 'oklch(0.9940 0 0)',
      foreground: 'oklch(0 0 0)',
      card: 'oklch(0.9940 0 0)',
      sidebar: 'oklch(0.9777 0.0051 247.8763)',
      primary: 'oklch(0.7830 0.0384 132.7370)',
      border: 'oklch(0.9300 0.0094 286.2156)',
      'primary-foreground': 'oklch(0 0 0)',
    },
    dark: {
      background: 'oklch(0.1173 0.0090 73.4751)',
      foreground: 'oklch(0.9796 0.0017 67.8026)',
      card: 'oklch(0.1609 0.0115 80.9823)',
      sidebar: 'oklch(0.0986 0.0063 72.5271)',
      primary: 'oklch(0.7830 0.0384 132.7370)',
      border: 'oklch(0.2806 0.0246 82.6847)',
      'primary-foreground': 'oklch(0.0986 0.0063 72.5271)',
    },
  },
  {
    key: 'japan-blues',
    name: 'Japan Blues',
    light: {
      background: 'oklch(0.9818 0.0054 95.0986)',
      foreground: 'oklch(0.1450 0 0)',
      card: 'oklch(0.9818 0.0054 95.0986)',
      sidebar: 'oklch(0.9663 0.0080 98.8792)',
      primary: 'oklch(0.7040 0.0400 256.7880)',
      border: 'oklch(0.8690 0.0050 56.3660)',
      'primary-foreground': 'oklch(1.0000 0 0)',
    },
    dark: {
      background: 'oklch(0.2679 0.0036 106.6427)',
      foreground: 'oklch(0.8074 0.0142 93.0137)',
      card: 'oklch(0.2679 0.0036 106.6427)',
      sidebar: 'oklch(0.2357 0.0024 67.7077)',
      primary: 'oklch(0.9010 0.0580 230.9020)',
      border: 'oklch(0.3618 0.0101 106.8928)',
      'primary-foreground': 'oklch(0.1450 0 0)',
    },
  },
]

const modes: readonly AppearanceMode[] = ['system', 'light', 'dark']
const densities: readonly AppearanceDensity[] = ['comfortable', 'compact']
const motions: readonly AppearanceMotion[] = ['standard', 'reduced']

export function parseAppearance(
  raw: string | null,
  legacyTheme: string | null = null,
): AppearancePrefs {
  const next: AppearancePrefs = {
    ...defaultAppearance,
    mode: legacyTheme === 'dark' || legacyTheme === 'light' ? legacyTheme : 'system',
  }
  if (raw) {
    try {
      const value: unknown = JSON.parse(raw)
      if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>
        if (
          typeof record.theme === 'number' &&
          Number.isInteger(record.theme) &&
          record.theme >= 0 &&
          record.theme < appearanceThemes.length
        ) {
          next.theme = record.theme
        }
        if (typeof record.mode === 'string' && modes.includes(record.mode as AppearanceMode)) {
          next.mode = record.mode as AppearanceMode
        }
        if (
          typeof record.density === 'string' &&
          densities.includes(record.density as AppearanceDensity)
        ) {
          next.density = record.density as AppearanceDensity
        }
        if (
          typeof record.motion === 'string' &&
          motions.includes(record.motion as AppearanceMotion)
        ) {
          next.motion = record.motion as AppearanceMotion
        }
      }
    } catch {
      // 损坏的本地偏好回退到默认值与旧版主题键。
    }
  }
  return next
}

export function resolveDarkMode(mode: AppearanceMode, systemDark: boolean) {
  return mode === 'dark' || (mode === 'system' && systemDark)
}
