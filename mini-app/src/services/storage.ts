export interface Profile {
  userName: string
  streakDays: number
  lastActiveDate: string
  totalTests: number
  totalCorrect: number
  totalAnswered: number
}

export interface TestAttempt {
  id: string
  testId: string
  title: string
  score: number
  total: number
  durationSec: number
  timestamp: number
  completed?: boolean
  answered?: number
}

export interface ActiveSession {
  testId: string
  currentIndex: number
  answers: Record<string, number>
  timeLeftSec: number
}

export interface StorageSchema {
  profile: Profile
  history_index: TestAttempt[]
  wrong_ids: string[]
  active_session: ActiveSession
}

const PREFIX = 'edki_'
const MAX_VALUE_LENGTH = 3900
const ACTIVE_SESSION_MIRROR = `${PREFIX}active_session_mirror`
const ACTIVE_SESSION_CLOUD_SYNCED_AT = `${PREFIX}active_session_cloud_synced_at`
const writeQueues = new Map<keyof StorageSchema, Promise<void>>()

function supportsCloudStorage(): boolean {
  const tg = window.Telegram?.WebApp
  if (!tg?.CloudStorage || !tg.version) return false
  const [major = 0, minor = 0] = tg.version.split('.').map(Number)
  return major > 6 || (major === 6 && minor >= 9)
}

function cloudCall<T>(call: (callback: (error: string | null, result?: T) => void) => void): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    call((error, result) => {
      if (error) reject(new Error(error))
      else resolve(result)
    })
  })
}

function enqueueWrite(key: keyof StorageSchema, operation: () => Promise<void>): Promise<void> {
  const previous = writeQueues.get(key) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(operation)
  writeQueues.set(key, next)
  void next.finally(() => {
    if (writeQueues.get(key) === next) writeQueues.delete(key)
  }).catch(() => undefined)
  return next
}

function decode<T>(value: string | null): T | null {
  if (value === null || value.trim() === '') return null
  try {
    return JSON.parse(value) as T
  } catch (error) {
    throw new Error(`Не вдалося прочитати збережені дані: ${String(error)}`)
  }
}

function fitValue<K extends keyof StorageSchema>(key: K, value: StorageSchema[K]): StorageSchema[K] {
  let candidate: unknown = value
  let serialized = JSON.stringify(candidate)
  while (serialized.length > MAX_VALUE_LENGTH && Array.isArray(candidate) && candidate.length > 0) {
    candidate = key === 'history_index'
      ? candidate.slice(0, -1)
      : candidate.slice(1)
    serialized = JSON.stringify(candidate)
  }
  if (serialized.length > MAX_VALUE_LENGTH) {
    throw new Error(`Значення «${key}» перевищує ліміт сховища Telegram і не може бути збережене.`)
  }
  return candidate as StorageSchema[K]
}

function compactSession(session: ActiveSession): ActiveSession {
  const answers: Record<string, number> = {}
  for (const [questionId, answer] of Object.entries(session.answers)) {
    const compactId = questionId.replace(/^booklet-(\d+)-q-(\d+)$/, 'b$1q$2')
    answers[compactId] = answer
  }
  return { ...session, answers }
}

function expandSession(session: ActiveSession): ActiveSession {
  const answers: Record<string, number> = {}
  for (const [questionId, answer] of Object.entries(session.answers)) {
    const fullId = questionId.replace(/^b(\d+)q(\d+)$/, 'booklet-$1-q-$2')
    answers[fullId] = answer
  }
  return { ...session, answers }
}

export const storage = {
  async getItem<K extends keyof StorageSchema>(key: K): Promise<StorageSchema[K] | null> {
    if (supportsCloudStorage()) {
      let cloudValue: StorageSchema[K] | null
      try {
        const value = await cloudCall<string>((callback) =>
          window.Telegram!.WebApp!.CloudStorage!.getItem(key, callback),
        )
        cloudValue = decode<StorageSchema[K]>(value ?? null)
      } catch (error) {
        if (key !== 'active_session') throw error
        const mirror = decode<{ savedAt: number; value: ActiveSession }>(
          window.localStorage.getItem(ACTIVE_SESSION_MIRROR),
        )
        if (!mirror) throw error
        console.warn('Telegram CloudStorage недоступне; використано локальну копію прогресу.', error)
        return mirror.value as StorageSchema[K]
      }
      if (key === 'active_session') {
        const mirror = decode<{ savedAt: number; value: ActiveSession }>(
          window.localStorage.getItem(ACTIVE_SESSION_MIRROR),
        )
        const cloudSyncedAt = Number(window.localStorage.getItem(ACTIVE_SESSION_CLOUD_SYNCED_AT) ?? 0)
        if (mirror && mirror.savedAt > cloudSyncedAt) {
          void storage.setItem('active_session', mirror.value).catch((error: unknown) => {
            console.error('Не вдалося синхронізувати локальний прогрес із CloudStorage.', error)
          })
          return mirror.value as StorageSchema[K]
        }
        return cloudValue ? expandSession(cloudValue as ActiveSession) as StorageSchema[K] : null
      }
      return cloudValue
    }
    if (key === 'active_session') {
      const mirror = decode<{ savedAt: number; value: ActiveSession }>(
        window.localStorage.getItem(ACTIVE_SESSION_MIRROR),
      )
      if (mirror) return mirror.value as StorageSchema[K]
    }
    return decode<StorageSchema[K]>(window.localStorage.getItem(`${PREFIX}${key}`))
  },

  saveLocalMirror(session: ActiveSession): void {
    const savedAt = Date.now()
    window.localStorage.setItem(ACTIVE_SESSION_MIRROR, JSON.stringify({
      savedAt,
      value: session,
    }))
    window.localStorage.setItem(`${PREFIX}active_session`, JSON.stringify(session))
  },

  async setItem<K extends keyof StorageSchema>(key: K, value: StorageSchema[K]): Promise<void> {
    const safeValue = fitValue(key, value)
    if (key === 'active_session') {
      if (supportsCloudStorage()) {
        try {
          storage.saveLocalMirror(safeValue as ActiveSession)
        } catch (error) {
          console.warn('Не вдалося створити локальну копію прогресу; CloudStorage все одно буде оновлено.', error)
        }
      } else {
        storage.saveLocalMirror(safeValue as ActiveSession)
      }
    }
    const cloudValue = key === 'active_session'
      ? compactSession(safeValue as ActiveSession)
      : safeValue
    const serialized = JSON.stringify(cloudValue)
    if (serialized.length > MAX_VALUE_LENGTH) {
      throw new Error(`Значення «${key}» перевищує ліміт Telegram CloudStorage у ${MAX_VALUE_LENGTH} символів.`)
    }
    return enqueueWrite(key, async () => {
      if (supportsCloudStorage()) {
        const success = await cloudCall<boolean>((callback) =>
          window.Telegram!.WebApp!.CloudStorage!.setItem(key, serialized, callback),
        )
        if (success === false) throw new Error(`Telegram не зберіг ключ «${key}».`)
        if (key === 'active_session') {
          const mirror = decode<{ savedAt: number; value: ActiveSession }>(
            window.localStorage.getItem(ACTIVE_SESSION_MIRROR),
          )
          if (mirror && JSON.stringify(compactSession(mirror.value)) === serialized) {
            window.localStorage.setItem(ACTIVE_SESSION_CLOUD_SYNCED_AT, String(mirror.savedAt))
          }
        }
        return
      }
      window.localStorage.setItem(`${PREFIX}${key}`, serialized)
    })
  },

  async removeItem<K extends keyof StorageSchema>(key: K): Promise<void> {
    if (key === 'active_session') {
      window.localStorage.removeItem(ACTIVE_SESSION_MIRROR)
      window.localStorage.removeItem(ACTIVE_SESSION_CLOUD_SYNCED_AT)
      window.localStorage.removeItem(`${PREFIX}active_session`)
    }
    return enqueueWrite(key, async () => {
      if (supportsCloudStorage()) {
        const success = await cloudCall<boolean>((callback) =>
          window.Telegram!.WebApp!.CloudStorage!.removeItem(key, callback),
        )
        if (success === false) throw new Error(`Telegram не видалив ключ «${key}».`)
        return
      }
      window.localStorage.removeItem(`${PREFIX}${key}`)
    })
  },

  async getKeys(): Promise<Array<keyof StorageSchema>> {
    const keys = supportsCloudStorage()
      ? (await cloudCall<string[]>((callback) => window.Telegram!.WebApp!.CloudStorage!.getKeys(callback))) ?? []
      : Object.keys(window.localStorage)
        .filter((key) => key.startsWith(PREFIX))
        .map((key) => key.slice(PREFIX.length))
    return keys.filter((key): key is keyof StorageSchema =>
      key === 'profile' || key === 'history_index' || key === 'wrong_ids' || key === 'active_session',
    )
  },
}
