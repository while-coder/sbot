import axios from 'axios'
import { desktopSettingsTheme } from './desktopSettings'

const http = axios.create()

export async function apiFetch(path: string, method = 'GET', body?: unknown): Promise<any> {
  try {
    if (!desktopSettingsTheme) console.log(`[API] ${method} ${path}`, body)
    const res = await http({ url: path, method, data: body })
    if (desktopSettingsTheme && res.data?.success === true && method !== 'GET' &&
        !path.endsWith('/generate-desc') && !path.endsWith('/oauth')) {
      window.parent.postMessage('sbot:desktop-settings-changed', '*')
    }
    return res.data
  } catch (e: any) {
    const msg = e.response?.data?.message || e.response?.data?.error || e.message
    throw new Error(msg)
  }
}
