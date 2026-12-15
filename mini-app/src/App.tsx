import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import AdminPanel from './components/AdminPanel'
import { AccessStatus, api } from './services/api'
import { ActiveSession, Profile, TestAttempt, storage } from './services/storage'

interface Question {
  id: string
  text: string
  options: string[]
  correctIndex: number
  explanation?: string
}

interface Test {
  id: string
  title: string
  category: string
  timeLimitSec: number
  questions: Question[]
}

interface AttemptResult {
  test: Test
  answers: Record<string, number>
  correct: number
  total: number
  answered: number
  durationSec: number
  reviewMode: boolean
  completed: boolean
}

type Screen = 'home' | 'quiz' | 'result' | 'history' | 'admin'
type Theme = 'light' | 'dark'

const REVIEW_TEST_ID = '__wrong__'
const emptyProfile = (userName: string): Profile => ({
  userName,
  streakDays: 0,
  lastActiveDate: '',
  totalTests: 0,
  totalCorrect: 0,
  totalAnswered: 0,
})

function displayName(): string {
  const user = window.Telegram?.WebApp?.initDataUnsafe?.user
  return [user?.first_name, user?.last_name].filter(Boolean).join(' ') || user?.username || 'Студенте'
}

function isOwnerTelegramUser(): boolean {
  const userId = window.Telegram?.WebApp?.initDataUnsafe?.user?.id
  return String(userId ?? '') === '665930566'
}

function getInitialTheme(): Theme {
  try {
    const savedTheme = window.localStorage.getItem('edki_theme')
    if (savedTheme === 'light' || savedTheme === 'dark') return savedTheme
  } catch (error) {
    console.warn('Не вдалося прочитати збережену тему.', error)
  }
  return window.Telegram?.WebApp?.colorScheme === 'dark' ? 'dark' : 'light'
}

function formatTime(seconds: number): string {
  const hours = Math.floor(seconds / 3600).toString().padStart(2, '0')
  const minutes = Math.floor((seconds % 3600) / 60).toString().padStart(2, '0')
  const remainder = (seconds % 60).toString().padStart(2, '0')
  return `${hours}:${minutes}:${remainder}`
}

function formatDurationLabel(seconds: number): string {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (hours === 0) return `${minutes} хв`
  if (minutes === 0) return `${hours} год`
  return `${hours} год ${minutes} хв`
}

function makeId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function haptic(style: 'light' | 'medium' | 'heavy' = 'light'): void {
  const tg = window.Telegram?.WebApp
  const [major = 0, minor = 0] = (tg?.version ?? '').split('.').map(Number)
  if ((major > 6 || (major === 6 && minor >= 1)) && tg?.HapticFeedback) {
    tg.HapticFeedback.impactOccurred(style)
  }
}

function App() {
  const [screen, setScreen] = useState<Screen>('home')
  const [theme, setTheme] = useState<Theme>(getInitialTheme)
  const [tests, setTests] = useState<Test[]>([])
  const [access, setAccess] = useState<AccessStatus | null>(null)
  const [profile, setProfile] = useState<Profile>(() => emptyProfile(displayName()))
  const [history, setHistory] = useState<TestAttempt[]>([])
  const [wrongIds, setWrongIds] = useState<string[]>([])
  const [activeSession, setActiveSession] = useState<ActiveSession | null>(null)
  const [session, setSession] = useState<ActiveSession | null>(null)
  const sessionRef = useRef<ActiveSession | null>(null)
  const [result, setResult] = useState<AttemptResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [requestStatus, setRequestStatus] = useState<'idle' | 'pending' | 'error'>('idle')
  const finishing = useRef(false)

  useEffect(() => {
    const tg = window.Telegram?.WebApp
    tg?.ready()
    tg?.expand()
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.style.colorScheme = theme
  }, [theme])

  const toggleTheme = () => {
    const nextTheme = theme === 'dark' ? 'light' : 'dark'
    setTheme(nextTheme)
    try {
      window.localStorage.setItem('edki_theme', nextTheme)
      setError('')
    } catch (themeError) {
      setError(`Не вдалося зберегти налаштування теми: ${String(themeError)}`)
    }
  }

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const currentAccess = await api.getAccess()
      const owner = isOwnerTelegramUser()
      const effectiveAccess: AccessStatus = {
        ...currentAccess,
        isAdmin: owner || currentAccess.isAdmin,
        hasAccess: owner || currentAccess.hasAccess,
      }
      setAccess(effectiveAccess)
      setTests(effectiveAccess.hasAccess ? await api.getQuestions<Test[]>() : [])
      const [savedProfile, savedHistory, savedWrongIds, savedSession] = await Promise.all([
        storage.getItem('profile'),
        storage.getItem('history_index'),
        storage.getItem('wrong_ids'),
        storage.getItem('active_session'),
      ])
      const loadedProfile = savedProfile ?? emptyProfile(displayName())
      if (!savedProfile) await storage.setItem('profile', loadedProfile)
      setProfile({ ...loadedProfile, userName: displayName() === 'Студенте' ? loadedProfile.userName : displayName() })
      setHistory(savedHistory ?? [])
      setWrongIds(savedWrongIds ?? [])
      setActiveSession(savedSession)
    } catch (loadError) {
      setAccess(null)
      setTests([])
      setError(`Не вдалося завантажити застосунок: ${String(loadError)}`)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    const flushSession = () => {
      const current = sessionRef.current
      if (!current) return
      try {
        storage.saveLocalMirror(current)
        void storage.setItem('active_session', current).catch((saveError: unknown) => {
          setError(`Не вдалося синхронізувати прогрес із Telegram: ${String(saveError)}`)
        })
      } catch (saveError) {
        setError(`Не вдалося зберегти локальну копію прогресу: ${String(saveError)}`)
      }
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushSession()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', flushSession)
    window.addEventListener('beforeunload', flushSession)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', flushSession)
      window.removeEventListener('beforeunload', flushSession)
    }
  }, [])

  const reviewTest = useMemo<Test>(() => ({
    id: REVIEW_TEST_ID,
    title: 'Робота над помилками',
    category: 'Повторення',
    timeLimitSec: 9000,
    questions: tests.flatMap((test) => test.questions).filter((question) => wrongIds.includes(question.id)),
  }), [wrongIds])

  const currentTest = useMemo(() => {
    if (!session) return null
    return session.testId === REVIEW_TEST_ID ? reviewTest : tests.find((test) => test.id === session.testId) ?? null
  }, [reviewTest, session])
  const currentQuestion = currentTest?.questions[session?.currentIndex ?? -1]
  const selectedAnswer = currentQuestion ? session?.answers[currentQuestion.id] : undefined
  const answered = selectedAnswer !== undefined
  const answerIsCorrect = currentQuestion !== undefined && selectedAnswer === currentQuestion.correctIndex
  const incorrectResultQuestions = result
    ? result.test.questions
      .map((question, index) => ({
        question,
        index,
        answer: result.answers[question.id],
      }))
      .filter((entry): entry is { question: Question; index: number; answer: number } =>
        entry.answer !== undefined && entry.answer !== entry.question.correctIndex,
      )
    : []

  const saveSession = useCallback((nextSession: ActiveSession) => {
    sessionRef.current = nextSession
    setSession(nextSession)
    setActiveSession(nextSession)
    void storage.setItem('active_session', nextSession).catch((saveError: unknown) => {
      setError(`Не вдалося зберегти прогрес: ${String(saveError)}`)
    })
  }, [])

  const startTest = useCallback((test: Test, saved?: ActiveSession) => {
    if (!test.questions.length) {
      setError('Немає питань для проходження тесту.')
      return
    }
    const nextSession = saved ?? {
      testId: test.id,
      currentIndex: 0,
      answers: {},
      timeLeftSec: test.timeLimitSec,
    }
    finishing.current = false
    sessionRef.current = nextSession
    setSession(nextSession)
    setActiveSession(nextSession)
    setScreen('quiz')
    setError('')
    if (!saved) {
      void storage.setItem('active_session', nextSession).catch((saveError: unknown) => {
        setError(`Не вдалося зберегти прогрес: ${String(saveError)}`)
      })
    }
  }, [])

  const finishTest = useCallback(async (finalSession: ActiveSession, test: Test, completed = true) => {
    if (finishing.current) return
    finishing.current = true
    haptic('medium')
    const reviewMode = finalSession.testId === REVIEW_TEST_ID
    const total = test.questions.length
    const answered = test.questions.filter((question) => finalSession.answers[question.id] !== undefined).length
    const correct = test.questions.reduce((count, question) =>
      count + (finalSession.answers[question.id] === question.correctIndex ? 1 : 0), 0)
    const durationSec = Math.max(0, (reviewMode ? 9000 : test.timeLimitSec) - finalSession.timeLeftSec)
    const attempt: TestAttempt = {
      id: makeId(),
      testId: finalSession.testId,
      title: test.title,
      score: correct,
      total,
      durationSec,
      timestamp: Date.now(),
      completed,
      answered,
    }
    const today = new Date().toISOString().slice(0, 10)
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
    const nextProfile: Profile = {
      ...profile,
      userName: displayName() === 'Студенте' ? profile.userName : displayName(),
      streakDays: profile.lastActiveDate === today
        ? profile.streakDays
        : profile.lastActiveDate === yesterday ? profile.streakDays + 1 : 1,
      lastActiveDate: today,
      totalTests: profile.totalTests + (completed && !reviewMode ? 1 : 0),
      totalCorrect: profile.totalCorrect + correct,
      totalAnswered: profile.totalAnswered + answered,
    }
    const nextWrongIds = new Set(wrongIds)
    test.questions.forEach((question) => {
      const answer = finalSession.answers[question.id]
      if (answer === question.correctIndex && reviewMode) nextWrongIds.delete(question.id)
      else if (answer !== undefined && answer !== question.correctIndex) nextWrongIds.add(question.id)
    })
    const nextHistory = [attempt, ...history].slice(0, 25)
    try {
      await Promise.all([
        storage.setItem('profile', nextProfile),
        storage.setItem('history_index', nextHistory),
        storage.setItem('wrong_ids', Array.from(nextWrongIds).slice(-250)),
        storage.removeItem('active_session'),
      ])
      setProfile(nextProfile)
      setHistory(nextHistory)
      setWrongIds(Array.from(nextWrongIds).slice(-250))
      setActiveSession(null)
    } catch (saveError) {
      setError(`Результат показано, але не всі дані вдалося зберегти: ${String(saveError)}`)
      setProfile(nextProfile)
      setHistory(nextHistory)
      setWrongIds(Array.from(nextWrongIds).slice(-250))
    }
    setResult({ test, answers: finalSession.answers, correct, total, answered, durationSec, reviewMode, completed })
    sessionRef.current = null
    setSession(null)
    setScreen('result')
  }, [history, profile, wrongIds])

  useEffect(() => {
    if (screen !== 'quiz' || !currentTest || finishing.current) return
    const timer = window.setInterval(() => {
      const previous = sessionRef.current
      if (!previous) return
      const updated = { ...previous, timeLeftSec: Math.max(0, previous.timeLeftSec - 1) }
      sessionRef.current = updated
      setSession(updated)
      setActiveSession(updated)
      try {
        storage.saveLocalMirror(updated)
      } catch (saveError) {
        setError(`Не вдалося зберегти локальну копію прогресу: ${String(saveError)}`)
      }
      if (updated.timeLeftSec % 10 === 0) {
        void storage.setItem('active_session', updated).catch((saveError: unknown) => {
          setError(`Не вдалося зберегти прогрес: ${String(saveError)}`)
        })
      }
      if (updated.timeLeftSec === 0) void finishTest(updated, currentTest)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [currentTest, finishTest, screen])

  const chooseAnswer = (answerIndex: number) => {
    const currentSession = sessionRef.current ?? session
    if (!currentSession || !currentQuestion || currentSession.answers[currentQuestion.id] !== undefined) return
    haptic()
    const updated = {
      ...currentSession,
      answers: { ...currentSession.answers, [currentQuestion.id]: answerIndex },
    }
    saveSession(updated)
  }

  const moveQuestion = (direction: -1 | 1) => {
    if (!session || !currentTest) return
    const currentIndex = Math.min(currentTest.questions.length - 1, Math.max(0, session.currentIndex + direction))
    saveSession({ ...session, currentIndex })
  }

  const resumeTest = () => {
    if (!activeSession) return
    const test = activeSession.testId === REVIEW_TEST_ID
      ? { ...reviewTest, questions: tests.flatMap((item) => item.questions).filter((question) => wrongIds.includes(question.id)) }
      : tests.find((item) => item.id === activeSession.testId)
    if (!test) {
      setError('Тест із незавершеної сесії більше недоступний.')
      return
    }
    startTest(test, activeSession)
  }

  if (loading) {
    return <main className="mx-auto flex min-h-screen max-w-3xl items-center justify-center px-5 text-muted">Завантаження збережень…</main>
  }

  if (!access) {
    return (
      <main className="mx-auto flex min-h-screen max-w-xl flex-col items-center justify-center px-5 text-center">
        <h1 className="text-2xl font-extrabold">Не вдалося підтвердити доступ</h1>
        <p role="alert" className="mt-3 text-muted">{error || 'Перевір підключення та відкрий застосунок через Telegram.'}</p>
        <button onClick={() => void refresh()} className="mt-5 rounded-xl bg-brand px-5 py-3 font-bold text-white">Спробувати ще раз</button>
      </main>
    )
  }

  if (!access.hasAccess) {
    return (
      <main className="mx-auto flex min-h-screen max-w-xl flex-col items-center justify-center px-5 text-center">
        <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-amber-50 text-3xl">🔒</div>
        <h1 className="text-2xl font-extrabold">Доступ ще не надано</h1>
        <p className="mt-3 text-muted">
          {requestStatus === 'pending'
            ? 'Заявку надано адміністратору. Очікуй схвалення.'
            : 'Надішли заявку — адміністратор має схвалити доступ вручну.'}
        </p>
        {requestStatus === 'pending'
          ? <button onClick={() => void refresh()} className="mt-5 rounded-xl border border-slate-200 bg-white px-5 py-3 font-bold">Перевірити доступ</button>
          : <button
              onClick={async () => {
                setRequestStatus('idle')
                setError('')
                try {
                  const result = await api.requestAccess()
                  setRequestStatus(result.status === 'pending' ? 'pending' : 'idle')
                  if (result.hasAccess) await refresh()
                } catch (requestError) {
                  setRequestStatus('error')
                  setError(String(requestError))
                }
              }}
              className="mt-5 rounded-xl bg-brand px-5 py-3 font-bold text-white"
            >
              Запросити доступ
            </button>}
        {requestStatus === 'error' && error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      </main>
    )
  }

  return (
    <main className="safe-bottom mx-auto min-h-screen max-w-3xl px-4 pb-10 pt-5 sm:px-6">
      <header className="mb-6 flex flex-col gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <button className="whitespace-nowrap text-left" onClick={() => { setScreen('home'); setError('') }} aria-label="На головну">
          <div className="text-xs font-bold uppercase tracking-[0.18em] text-brand">ЄДКІ · ПІДГОТОВКА</div>
          <div className="mt-1 text-base font-extrabold sm:text-lg">Тести для майбутніх лікарів</div>
        </button>
        <div className="flex w-full items-center gap-2 sm:w-auto sm:self-auto">
          <button onClick={toggleTheme} aria-label={`Увімкнути ${theme === 'dark' ? 'світлу' : 'темну'} тему`} className="flex-1 rounded-xl border border-slate-200 bg-white px-2 py-2.5 text-center text-sm font-semibold shadow-sm sm:w-24 sm:flex-none sm:py-2">
            {theme === 'dark' ? '☀️ Світла' : '🌙 Темна'}
          </button>
          <button onClick={() => setScreen('history')} className="flex-1 rounded-xl border border-slate-200 bg-white px-2 py-2.5 text-center text-sm font-semibold shadow-sm sm:w-24 sm:flex-none sm:py-2">
            Історія
          </button>
          {access.isAdmin && (
            <button onClick={() => setScreen('admin')} className="flex-1 rounded-xl border border-slate-200 bg-white px-2 py-2.5 text-center text-sm font-semibold shadow-sm sm:w-24 sm:flex-none sm:py-2">
              Адмінка
            </button>
          )}
        </div>
      </header>

      {error && <div role="alert" className="mb-4 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}

      {screen === 'home' && (
        <section>
          <div className="mb-5 rounded-3xl bg-gradient-to-br from-[#2149d8] to-[#6485ff] p-5 text-white shadow-lg shadow-blue-200">
            <div className="flex items-center gap-4">
              {window.Telegram?.WebApp?.initDataUnsafe?.user?.photo_url
                ? <img src={window.Telegram.WebApp.initDataUnsafe.user.photo_url} alt="" className="h-14 w-14 rounded-full border-2 border-white/60 object-cover" />
                : <div className="flex h-14 w-14 items-center justify-center rounded-full bg-white/20 text-xl font-bold">{profile.userName.slice(0, 1).toUpperCase()}</div>}
              <div><p className="text-sm text-blue-100">Вітаємо,</p><h1 className="text-xl font-bold">{profile.userName}</h1></div>
            </div>
            <div className="mt-5 grid grid-cols-3 gap-2">
              <Stat label="Пройдено" value={profile.totalTests} />
              <Stat label="Правильних" value={profile.totalAnswered ? `${Math.round(profile.totalCorrect / profile.totalAnswered * 100)}%` : '—'} />
              <Stat label="Серія днів" value={profile.streakDays} />
            </div>
          </div>

          {activeSession && (
            <button onClick={resumeTest} className="mb-3 w-full rounded-2xl border border-blue-200 bg-blue-50 p-4 text-left font-bold text-blue-800">
              <span className="block text-xs font-semibold uppercase tracking-wide text-blue-600">Є незавершений тест</span>
              <span className="mt-1 block">Продовжити тест →</span>
            </button>
          )}
          {wrongIds.length > 0 && (
            <button onClick={() => startTest(reviewTest)} className="mb-5 w-full rounded-2xl border border-amber-200 bg-amber-50 p-4 text-left font-bold text-amber-900">
              <span className="block text-xs font-semibold uppercase tracking-wide text-amber-700">Закріпіть складні теми</span>
              <span className="mt-1 block">Робота над помилками · {wrongIds.length} {questionWord(wrongIds.length)} →</span>
            </button>
          )}

          <div className="mb-3 flex items-end justify-between">
            <div><p className="text-sm font-semibold text-muted">Оберіть наступний крок</p><h2 className="text-2xl font-extrabold">Каталог тестів</h2></div>
            <span className="text-sm text-muted">{tests.length} тести</span>
          </div>
          <div className="space-y-3">
            {tests.map((test) => (
              <article key={test.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="mb-3 flex items-start justify-between gap-3">
                  <div><span className="text-xs font-bold uppercase tracking-wide text-brand">{test.category}</span><h3 className="mt-1 text-lg font-bold">{test.title}</h3></div>
                  <span className="rounded-lg bg-slate-100 px-2 py-1 text-xs font-semibold text-muted">{test.questions.length} питань</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted">⏱ {formatDurationLabel(test.timeLimitSec)}</span>
                  <button onClick={() => startTest(test)} className="rounded-xl bg-brand px-4 py-2.5 text-sm font-bold text-white hover:bg-blue-700">Почати тест</button>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {screen === 'quiz' && session && currentTest && currentQuestion && (
        <section>
          <div className="mb-4 flex items-center justify-between gap-3">
            <div><p className="text-sm font-semibold text-muted">{currentTest.category}</p><h1 className="text-xl font-extrabold">{currentTest.title}</h1></div>
            <div className={`rounded-xl px-3 py-2 font-mono text-lg font-bold ${session.timeLeftSec < 60 ? 'bg-red-100 text-red-700' : 'bg-white text-ink shadow-sm'}`} aria-live="polite">
              {formatTime(session.timeLeftSec)}
            </div>
          </div>
          <div className="mb-5">
            <div className="mb-2 flex justify-between text-sm font-semibold text-muted"><span>Питання {session.currentIndex + 1} з {currentTest.questions.length}</span><span>{Math.round((session.currentIndex + 1) / currentTest.questions.length * 100)}%</span></div>
            <div className="h-2 overflow-hidden rounded-full bg-slate-200"><div className="h-full rounded-full bg-brand transition-all" style={{ width: `${(session.currentIndex + 1) / currentTest.questions.length * 100}%` }} /></div>
          </div>
          <article className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
            <p className="mb-6 text-xl font-bold leading-relaxed">{currentQuestion.text}</p>
            <div className="space-y-3">
              {currentQuestion.options.map((option, index) => {
                const selected = selectedAnswer === index
                const correctAnswer = answered && index === currentQuestion.correctIndex
                const incorrectSelection = answered && selected && !answerIsCorrect
                const optionClass = correctAnswer
                  ? 'border-emerald-500 bg-emerald-50 text-emerald-950'
                  : incorrectSelection
                    ? 'border-red-400 bg-red-50 text-red-950'
                    : selected
                      ? 'border-brand bg-blue-50 text-blue-950'
                      : 'border-slate-200 bg-white hover:border-slate-400'
                const badgeClass = correctAnswer
                  ? 'border-emerald-600 bg-emerald-600 text-white'
                  : incorrectSelection
                    ? 'border-red-500 bg-red-500 text-white'
                    : selected
                      ? 'border-brand bg-brand text-white'
                      : 'border-slate-300 text-muted'
                return (
                  <button key={`${currentQuestion.id}-${index}`} onClick={() => chooseAnswer(index)} aria-pressed={selected} disabled={answered}
                    className={`flex w-full items-start gap-3 rounded-2xl border p-4 text-left transition disabled:cursor-default ${optionClass}`}>
                    <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-sm font-bold ${badgeClass}`}>{String.fromCharCode(65 + index)}</span>
                    <span className="pt-0.5 font-medium">{option}</span>
                  </button>
                )
              })}
            </div>
            {answered && (
              <div role="status" aria-live="polite" className={`mt-4 rounded-2xl border p-4 ${answerIsCorrect ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-red-200 bg-red-50 text-red-900'}`}>
                <p className="font-bold">{answerIsCorrect ? '✓ Правильно!' : '✗ Неправильно'}</p>
                {!answerIsCorrect && <p className="mt-1 text-sm">Правильна відповідь: {currentQuestion.options[currentQuestion.correctIndex]}</p>}
                {currentQuestion.explanation && <p className="mt-2 text-sm leading-relaxed">{currentQuestion.explanation}</p>}
              </div>
            )}
          </article>
          <div className="mt-4 flex items-center justify-between gap-3">
            <button disabled={session.currentIndex === 0} onClick={() => moveQuestion(-1)} className="rounded-xl border border-slate-200 bg-white px-4 py-3 font-semibold disabled:opacity-40">← Назад</button>
            {session.currentIndex < currentTest.questions.length - 1
              ? <button onClick={() => moveQuestion(1)} className="rounded-xl bg-brand px-5 py-3 font-bold text-white">Далі →</button>
              : <button onClick={() => void finishTest(session, currentTest)} className="rounded-xl bg-emerald-600 px-5 py-3 font-bold text-white">Завершити тест</button>}
          </div>
          <button onClick={() => void finishTest(session, currentTest, false)} className="mt-4 w-full py-2 text-sm font-semibold text-muted underline underline-offset-4">Завершити достроково</button>
        </section>
      )}

      {screen === 'result' && result && (
        <section>
          <div className="rounded-3xl bg-white p-6 text-center shadow-sm">
            <div className="mx-auto flex h-24 w-24 items-center justify-center rounded-full bg-blue-50 text-3xl font-extrabold text-brand">{result.total ? Math.round(result.correct / result.total * 100) : 0}%</div>
            <p className="mt-4 text-sm font-semibold uppercase tracking-wide text-muted">Результат тесту</p>
            <h1 className="mt-1 text-2xl font-extrabold">{result.test.title}</h1>
            <p className="mt-2 text-lg font-bold">{result.correct} із {result.total} правильних</p>
            {!result.completed && <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800">Не завершено · не зараховано до пройдених ({result.answered}/{result.total} відповідей)</p>}
            <p className="mt-1 text-sm text-muted">Час проходження: {formatTime(result.durationSec)}</p>
            <button onClick={() => { setScreen('home'); setResult(null); setError('') }} className="mt-5 w-full rounded-xl bg-brand px-4 py-3 font-bold text-white">До каталогу тестів</button>
          </div>
          <h2 className="mb-3 mt-7 text-xl font-extrabold">
            {incorrectResultQuestions.length > 0
              ? `Питання для повторення · ${incorrectResultQuestions.length}`
              : 'Перевірка відповідей'}
          </h2>
          {incorrectResultQuestions.length === 0
            ? <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-center font-semibold text-emerald-900">
                Помилок серед наданих відповідей немає.
              </div>
            : <div className="space-y-3">
                {incorrectResultQuestions.map(({ question, index, answer }) => (
                  <article key={question.id} className="rounded-2xl border border-red-200 bg-white p-4">
                    <p className="text-sm font-bold text-red-700">Питання {index + 1} · Неправильно</p>
                    <p className="mt-1 font-bold">{question.text}</p>
                    <p className="mt-2 text-sm text-red-700">Ваша відповідь: {question.options[answer]}</p>
                    <p className="mt-1 text-sm text-emerald-800">Правильна відповідь: {question.options[question.correctIndex]}</p>
                    {question.explanation && <p className="mt-2 border-t border-slate-100 pt-2 text-sm leading-relaxed text-muted">{question.explanation}</p>}
                  </article>
                ))}
              </div>}
        </section>
      )}

      {screen === 'history' && (
        <section>
          <div className="mb-5"><p className="text-sm font-semibold text-muted">Ваш прогрес</p><h1 className="text-2xl font-extrabold">Історія спроб</h1></div>
          {history.length === 0
            ? <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-muted">Спроб поки немає. Пройдіть перший тест!</div>
            : <div className="space-y-3">{history.map((attempt) => (
              <article key={attempt.id} className="flex items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4">
                <div><h2 className="font-bold">{attempt.title}</h2><p className="mt-1 text-sm text-muted">{new Date(attempt.timestamp).toLocaleString('uk-UA')} · {formatTime(attempt.durationSec)}{attempt.completed === false ? ` · Не завершено (${attempt.answered ?? 0}/${attempt.total})` : ''}</p></div>
                <div className="shrink-0 text-right"><p className="font-extrabold text-brand">{attempt.total ? Math.round(attempt.score / attempt.total * 100) : 0}%</p><p className="text-xs text-muted">{attempt.score}/{attempt.total}</p></div>
              </article>
            ))}</div>}
          <button onClick={() => setScreen('home')} className="mt-5 w-full rounded-xl bg-brand px-4 py-3 font-bold text-white">До каталогу тестів</button>
        </section>
      )}

      {screen === 'admin' && access.isAdmin && (
        <AdminPanel onBack={() => setScreen('home')} />
      )}
    </main>
  )
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return <div className="rounded-2xl bg-white/15 p-3"><p className="text-xs text-blue-100">{label}</p><p className="mt-1 text-xl font-extrabold">{value}</p></div>
}

function questionWord(count: number): string {
  const remainder = count % 10
  const lastTwo = count % 100
  if (remainder === 1 && lastTwo !== 11) return 'питання'
  if (remainder >= 2 && remainder <= 4 && (lastTwo < 12 || lastTwo > 14)) return 'питання'
  return 'питань'
}

export default App
