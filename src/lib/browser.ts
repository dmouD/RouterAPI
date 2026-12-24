export function readLocal(key: string) {
  try {
    return localStorage.getItem('routerapi.' + key)
  } catch {
    return null
  }
}

export function saveLocal(key: string, value: string) {
  try {
    localStorage.setItem('routerapi.' + key, value)
    return true
  } catch {
    return false
  }
}

export function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
