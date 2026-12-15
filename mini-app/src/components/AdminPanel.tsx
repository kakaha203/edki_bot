import { FormEvent, useCallback, useEffect, useState } from 'react'
import { AccessRequest, AdminSummary, AdminUser, api } from '../services/api'

interface AdminPanelProps {
  onBack: () => void
}

export default function AdminPanel({ onBack }: AdminPanelProps) {
  const [summary, setSummary] = useState<AdminSummary | null>(null)
  const [users, setUsers] = useState<AdminUser[]>([])
  const [requests, setRequests] = useState<AccessRequest[]>([])
  const [query, setQuery] = useState('')
  const [targetId, setTargetId] = useState('')
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const refresh = useCallback(async (search: string) => {
    setLoading(true)
    setError('')
    try {
      const [nextSummary, nextUsers, nextRequests] = await Promise.all([
        api.getAdminSummary(),
        api.getAdminUsers(search),
        api.getAccessRequests(),
      ])
      setSummary(nextSummary)
      setUsers(nextUsers)
      setRequests(nextRequests)
    } catch (loadError) {
      setError(String(loadError))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh('')
  }, [refresh])

  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void refresh(query)
  }

  const updateAccess = async (userId: string, granted: boolean, username = ''): Promise<boolean> => {
    setBusyId(userId)
    setError('')
    setNotice('')
    try {
      if (username) {
        await api.setUsernameAccess(username, granted)
      } else {
        await api.setUserAccess(userId, granted)
      }
      setNotice(granted
        ? `Доступ надано користувачу ${username ? `@${username}` : userId}.`
        : `Доступ користувача ${username ? `@${username}` : userId} відкликано.`)
      await refresh(query)
      return true
    } catch (updateError) {
      setError(String(updateError))
      return false
    } finally {
      setBusyId('')
    }
  }

  const submitGrant = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const target = targetId.trim()
    if (/^\d{1,20}$/.test(target) && !/^0+$/.test(target)) {
      if (await updateAccess(target, true)) setTargetId('')
      return
    }

    setBusyId(target)
    setError('')
    setNotice('')
    try {
      const result = await api.setUsernameAccess(target, true)
      setNotice(
        result.resolved
          ? `Доступ надано користувачу @${result.username}.`
          : `Заявку @${result.username} збережено: доступ буде видано після входу в Mini App.`,
      )
      setTargetId('')
      await refresh(query)
    } catch (grantError) {
      setError(String(grantError))
    } finally {
      setBusyId('')
    }
  }

  const decideRequest = async (userId: string, approved: boolean) => {
    setBusyId(userId)
    setError('')
    setNotice('')
    try {
      await api.decideAccessRequest(userId, approved)
      setNotice(approved ? `Доступ користувачу ${userId} схвалено.` : `Заявку користувача ${userId} відхилено.`)
      await refresh(query)
    } catch (decisionError) {
      setError(String(decisionError))
    } finally {
      setBusyId('')
    }
  }

  return (
    <section>
      <div className="mb-5 flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-muted">Керування доступом</p>
          <h1 className="text-2xl font-extrabold">Адмін-панель</h1>
        </div>
        <button onClick={onBack} className="rounded-xl border border-slate-200 bg-white px-4 py-2 font-semibold">Назад</button>
      </div>

      {error && <div role="alert" className="mb-4 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}
      {notice && <div role="status" className="mb-4 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">{notice}</div>}

      <div className="mb-5 grid grid-cols-3 gap-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <p className="text-sm text-muted">Користувачів</p>
          <p className="mt-1 text-2xl font-extrabold">{summary?.users ?? '—'}</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <p className="text-sm text-muted">З доступом</p>
          <p className="mt-1 text-2xl font-extrabold">{summary?.grantedUsers ?? '—'}</p>
        </div>
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <p className="text-sm text-amber-800">Запитів</p>
          <p className="mt-1 text-2xl font-extrabold">{summary?.pendingRequests ?? 0}</p>
        </div>
      </div>

      {requests.length > 0 && (
        <div className="mb-5 rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <h2 className="mb-3 font-extrabold text-amber-950">Запити на доступ</h2>
          <div className="space-y-2">
            {requests.map((request) => {
              const name = [request.firstName, request.lastName].filter(Boolean).join(' ')
                || (request.username ? `@${request.username}` : `ID ${request.userId}`)
              return (
                <article key={request.userId} className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-white p-3">
                  <div className="min-w-0">
                    <p className="truncate font-bold">{name}</p>
                    <p className="text-xs text-muted">
                      {request.username ? `@${request.username} · ` : ''}{request.userId}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <button
                      disabled={busyId !== ''}
                      onClick={() => void decideRequest(request.userId, false)}
                      className="rounded-lg border border-red-200 px-3 py-2 text-sm font-bold text-red-700"
                    >
                      Відхилити
                    </button>
                    <button
                      disabled={busyId !== ''}
                      onClick={() => void decideRequest(request.userId, true)}
                      className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-bold text-white"
                    >
                      Схвалити
                    </button>
                  </div>
                </article>
              )
            })}
          </div>
        </div>
      )}

      <form onSubmit={submitGrant} className="mb-5 rounded-2xl border border-slate-200 bg-white p-4">
        <label htmlFor="grant-user-id" className="mb-2 block font-bold">Надати безплатний доступ за username або Telegram ID</label>
        <div className="flex gap-2">
          <input
            id="grant-user-id"
            value={targetId}
            onChange={(event) => setTargetId(event.target.value)}
            placeholder="@username або 123456789"
            className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2.5"
          />
          <button disabled={busyId !== ''} className="rounded-xl bg-brand px-4 py-2.5 font-bold text-white disabled:opacity-50">Надати</button>
        </div>
      </form>

      <form onSubmit={submitSearch} className="mb-3 flex gap-2">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Пошук за ім’ям, username або ID"
          className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2.5"
        />
        <button className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 font-semibold">Знайти</button>
      </form>

      {loading
        ? <p className="py-6 text-center text-muted">Завантаження користувачів…</p>
        : users.length === 0
          ? <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-muted">Користувачів не знайдено.</div>
          : <div className="space-y-3">
              {users.map((user) => {
                const name = [user.firstName, user.lastName].filter(Boolean).join(' ')
                  || (user.username ? `@${user.username}` : `ID ${user.userId}`)
                return (
                  <article key={user.userId} className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4">
                    <div className="min-w-0">
                      <p className="truncate font-bold">{name}</p>
                      <p className="truncate text-sm text-muted">
                        {user.username ? `@${user.username} · ` : ''}{user.userId}
                      </p>
                      <p className="mt-1 text-xs text-muted">
                        {user.hasAccess ? 'Доступ надано' : 'Доступу немає'}
                      </p>
                    </div>
                    <button
                      disabled={busyId !== ''}
                      onClick={() => void updateAccess(user.userId, !user.hasAccess, user.username)}
                      className={`shrink-0 rounded-xl px-3 py-2 text-sm font-bold text-white disabled:opacity-50 ${user.hasAccess ? 'bg-red-600' : 'bg-emerald-600'}`}
                    >
                      {busyId === user.userId ? 'Зачекай…' : user.hasAccess ? 'Відкликати' : 'Надати'}
                    </button>
                  </article>
                )
              })}
            </div>}
    </section>
  )
}
