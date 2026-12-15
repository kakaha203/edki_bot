export interface AccessStatus {
  userId: string
  isAdmin: boolean
  hasAccess: boolean
}

export interface AdminSummary {
  users: number
  grantedUsers: number
  pendingRequests: number
}

export interface AccessRequest {
  userId: string
  status: 'pending'
  requestedAt: string
  firstName: string
  lastName: string
  username: string
}

export interface AdminUser {
  userId: string
  firstName: string
  lastName: string
  username: string
  lastSeenAt: string
  hasAccess: boolean
}

const apiBaseUrl = (
  import.meta.env.VITE_API_BASE_URL
  || 'https://edki-access-api.salabayivan0.workers.dev'
)?.replace(/\/+$/, '')

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (!apiBaseUrl) {
    throw new Error('Сервер доступу ще не налаштовано. Перевірте VITE_API_BASE_URL.')
  }
  const initData = window.Telegram?.WebApp?.initData?.trim()
  if (!initData) {
    throw new Error('Відкрий застосунок через Telegram, щоб підтвердити особу.')
  }

  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...init,
    headers: {
      'X-Telegram-Init-Data': initData,
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })
  const result = await response.json().catch(() => null) as { detail?: string } | null
  if (!response.ok) {
    throw new Error(result?.detail ?? `Помилка сервера (${response.status}).`)
  }
  return result as T
}

export const api = {
  getAccess: () => request<AccessStatus>('/api/access'),
  getQuestions: <T>() => request<T>('/api/questions'),
  getAdminSummary: () => request<AdminSummary>('/api/admin/summary'),
  requestAccess: () =>
    request<{ status: string; hasAccess: boolean }>('/api/access/request', { method: 'POST' }),
  getAccessRequests: () =>
    request<AccessRequest[]>('/api/admin/access-requests'),
  decideAccessRequest: (userId: string, approved: boolean) =>
    request<{ userId: string; status: string; hasAccess: boolean }>(
      `/api/admin/access-requests/${encodeURIComponent(userId)}`,
      { method: 'PUT', body: JSON.stringify({ approved }) },
    ),
  getAdminUsers: (query = '') =>
    request<AdminUser[]>(`/api/admin/users?q=${encodeURIComponent(query)}`),
  setUserAccess: (userId: string, granted: boolean) =>
    request<{ userId: string; hasAccess: boolean }>(
      `/api/admin/users/${encodeURIComponent(userId)}/access`,
      { method: 'PUT', body: JSON.stringify({ granted }) },
    ),
  setUsernameAccess: (username: string, granted: boolean) =>
    request<{ username: string; userId: string | null; hasAccess: boolean; resolved: boolean }>(
      '/api/admin/access-by-username',
      { method: 'PUT', body: JSON.stringify({ username, granted }) },
    ),
}
