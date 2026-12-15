import { isTauri } from '@tauri-apps/api/core'
import { debug, error, info, warn } from '@tauri-apps/plugin-log'

function formatLogArgument(value: unknown): string {
  if (value instanceof Error) return value.stack ?? value.message
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

export function setupLogger(): void {
  if (!isTauri()) return

  const loggers = { log: debug, debug, info, warn, error }
  for (const method of Object.keys(loggers) as Array<keyof typeof loggers>) {
    const original = console[method].bind(console)
    console[method] = (...args: unknown[]) => {
      original(...args)
      try {
        void loggers[method](args.map(formatLogArgument).join(' ')).catch(() => {})
      } catch {
        // 日志格式化失败时保留原始 console 输出。
      }
    }
  }
}
