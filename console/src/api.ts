export type Model = { id: string; yag_loopback_only?: boolean; yag_remote_https?: boolean; yag_dedicated?: boolean }
export type Status = { version?: string; uptime_seconds: number; active_connections: number }
export type OllamaModel = {
  name: string; size?: number; capabilities?: string[]; remote_host?: string
  details?: { parameter_size?: string; quantization_level?: string; context_length?: number }
}
export type LoadedModel = { name?: string; model?: string; size_vram?: number; context_length?: number }

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

/** Every request goes to the YAG that served this page, never anywhere else. */
export async function call(key: string, path: string, options: RequestInit = {}) {
  let response: Response
  try {
    response = await fetch(path, { ...options, cache: 'no-store', headers: { Authorization: `Bearer ${key}`, ...options.headers } })
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error
    throw new ApiError('YAG is not answering. Check that it is running.', 0)
  }
  if (!response.ok) {
    let message = `YAG answered with HTTP ${response.status}.`
    try { message = (await response.json()).error?.message || message } catch { /* the body is not JSON */ }
    throw new ApiError(message, response.status)
  }
  return response
}
export const get = async <T,>(key: string, path: string) => (await call(key, path)).json() as Promise<T>
export const post = async <T,>(key: string, path: string, body: unknown) => (await call(key, path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})).json() as Promise<T>

export type Place = 'here' | 'network' | 'internet'
const local = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
export const placeName: Record<Place, string> = {
  here: local ? 'This computer' : 'YAG computer', network: 'Your network', internet: 'Internet',
}
/** The Host classifies the configured address; a model provider cannot change it. */
export const placeOf = (model?: Model): Place =>
  model?.yag_remote_https ? 'internet' : model?.yag_loopback_only ? 'here' : 'network'

export function bytes(value?: number) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'Not reported'
  const units = ['bytes', 'KiB', 'MiB', 'GiB', 'TiB']
  let unit = 0
  while (value >= 1024 && unit < 4) { value /= 1024; unit++ }
  return `${value.toFixed(unit > 2 ? 1 : 0)} ${units[unit]}`
}
export function duration(seconds: number) {
  const days = Math.floor(seconds / 86400), hours = Math.floor(seconds % 86400 / 3600), minutes = Math.floor(seconds % 3600 / 60)
  return days ? `${days} d ${hours} h` : hours ? `${hours} h ${minutes} min` : minutes ? `${minutes} min` : 'less than a minute'
}
