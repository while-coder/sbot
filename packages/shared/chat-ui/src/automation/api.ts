import { inject, type Ref } from 'vue'

export function useAutomationApi() {
  const baseUrl = inject<Readonly<Ref<string>> | null>('chatBaseUrl', null)

  return async (path: string, method = 'GET', body?: unknown) => {
    const response = await fetch(`${baseUrl?.value ?? ''}${path}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const result = await response.json().catch(() => null)
    if (!response.ok || result?.success === false) {
      throw new Error(result?.message || result?.error || response.statusText || String(response.status))
    }
    return result
  }
}
