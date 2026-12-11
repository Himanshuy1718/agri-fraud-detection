// Talks to the AgriTrust API. Adds the login token to every request and turns error
// responses into readable messages.

export const API_URL = (import.meta.env.VITE_API_URL ?? 'http://127.0.0.1:8001').replace(/\/$/, '')
const TOKEN_KEY = 'agritrust_token'
const USER_KEY = 'agritrust_user'

export const session = {
  token: () => localStorage.getItem(TOKEN_KEY),
  user: () => JSON.parse(localStorage.getItem(USER_KEY) ?? 'null'),
  save(token, user) {
    localStorage.setItem(TOKEN_KEY, token)
    localStorage.setItem(USER_KEY, JSON.stringify(user))
  },
  clear() {
    localStorage.removeItem(TOKEN_KEY)
    localStorage.removeItem(USER_KEY)
  },
}

export class ApiError extends Error {
  constructor(status, body) {
    // Validation errors (422) list each bad field; show the first one
    const first = body?.errors?.[0]
    const detail = first ? `${first.field ? `${first.field}: ` : ''}${first.message}` : body?.detail
    super(detail || `Request failed (${status})`)
    this.status = status
    this.body = body
  }
}

async function request(path, { method = 'GET', body, form, raw = false } = {}) {
  const headers = {}
  const token = session.token()
  if (token) headers.Authorization = `Bearer ${token}`
  let payload
  if (form) payload = form // FormData: the browser sets the multipart header itself
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }

  let res
  try {
    res = await fetch(`${API_URL}${path}`, { method, headers, body: payload })
  } catch {
    throw new ApiError(0, { detail: `Cannot reach the API at ${API_URL}. Is the backend running?` })
  }

  if (res.status === 401 && token) {
    // Token expired: forget it and let the app send the user to the login page
    session.clear()
    window.dispatchEvent(new Event('agritrust:logout'))
  }
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null))
  if (raw) return res.blob()
  return res.status === 204 ? null : res.json()
}

/** Turn {a: 1, b: undefined} into "?a=1" (empty values are left out). */
export function qs(params) {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')
  return entries.length ? `?${new URLSearchParams(entries)}` : ''
}

export const api = {
  get: (path) => request(path),
  post: (path, body) => request(path, { method: 'POST', body }),
  put: (path, body) => request(path, { method: 'PUT', body }),
  patch: (path, body) => request(path, { method: 'PATCH', body }),
  upload: (path, form) => request(path, { method: 'POST', form }),
  /** Files that need the login token (certificate PDF, QR image): returns a temporary object URL. */
  fileUrl: async (path) => URL.createObjectURL(await request(path, { raw: true })),
}
