import { ApiError, verifyTelegramInitData } from './auth.js'

function allowedOrigins(env) {
  return (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
}

function corsHeaders(request, env) {
  const headers = new Headers({
    'Access-Control-Allow-Headers': 'Content-Type, X-Telegram-Init-Data',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Vary': 'Origin',
  })
  const origin = request.headers.get('Origin')
  if (origin && allowedOrigins(env).includes(origin)) {
    headers.set('Access-Control-Allow-Origin', origin)
  }
  return headers
}

function jsonResponse(request, env, data, status = 200) {
  const headers = corsHeaders(request, env)
  headers.set('Content-Type', 'application/json; charset=utf-8')
  return new Response(JSON.stringify(data), { status, headers })
}

function requireOrigin(request, env) {
  const origin = request.headers.get('Origin')
  if (origin && !allowedOrigins(env).includes(origin)) {
    throw new ApiError(403, 'Цей сайт не має дозволу звертатися до API.')
  }
}

async function authenticate(request, env) {
  const initData = request.headers.get('X-Telegram-Init-Data') || ''
  return verifyTelegramInitData(initData, env.BOT_TOKEN)
}

function escapeTelegramHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

export async function notifyOwnerAboutAccessRequest(env, user) {
  if (!env.BOT_TOKEN) return
  const adminId = String(env.ADMIN_TELEGRAM_ID || '665930566').trim()
  if (!adminId) return

  const name = [user.firstName, user.lastName].filter(Boolean).join(' ') || 'Користувач'
  const username = user.username ? `@${escapeTelegramHtml(user.username)}\n` : ''
  const text =
    '<b>Новий запит на доступ до ЕДКІ</b>\n\n' +
    `${escapeTelegramHtml(name)}\n` +
    username +
    `<code>${escapeTelegramHtml(user.id)}</code>\n\n` +
    'Відкрий адмінку Mini App, щоб схвалити або відхилити запит.'

  try {
    await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: adminId,
        text,
        parse_mode: 'HTML',
      }),
    })
  } catch (error) {
    console.error('Failed to send Telegram access-request notification', error)
  }
}

function requireAdmin(user, env) {
  const adminId = String(env.ADMIN_TELEGRAM_ID || '665930566').trim()
  if (!adminId) {
    throw new ApiError(503, 'На сервері не налаштовано ID адміністратора.')
  }
  if (user.id !== adminId) {
    throw new ApiError(403, 'Ця дія доступна лише адміністратору.')
  }
}

function isAdminUser(user, env) {
  return user.id === String(env.ADMIN_TELEGRAM_ID || '665930566').trim()
}

async function registerUser(db, user) {
  await db.prepare(
    `INSERT INTO app_users (telegram_id, first_name, last_name, username, last_seen_at)
     VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(telegram_id) DO UPDATE SET
       first_name = excluded.first_name,
       last_name = excluded.last_name,
       username = excluded.username,
       last_seen_at = CURRENT_TIMESTAMP`,
  ).bind(user.id, user.firstName, user.lastName, user.username).run()

  if (user.username) {
    const pending = await db.prepare(
      'SELECT active FROM pending_access_grants WHERE username = ?',
    ).bind(user.username.toLowerCase().replace(/^@/, '')).first()
    if (pending) {
      await db.prepare(
        `INSERT INTO access_grants (telegram_id, active, granted_by, granted_at, updated_at)
         VALUES (?, ?, 'username', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         ON CONFLICT(telegram_id) DO UPDATE SET
           active = excluded.active,
           updated_at = CURRENT_TIMESTAMP`,
      ).bind(user.id, pending.active).run()
    }
  }
}

async function hasAccess(db, userId) {
  const grant = await db.prepare(
    'SELECT active FROM access_grants WHERE telegram_id = ?',
  ).bind(userId).first()
  return grant?.active === 1
}

async function requireUserAccess(db, user, env) {
  await registerUser(db, user)
  const isAdmin = isAdminUser(user, env)
  if (!isAdmin && !await hasAccess(db, user.id)) {
    throw new ApiError(403, 'Доступ до тестів ще не надано.')
  }
  return isAdmin
}

async function getQuestions(db) {
  const [testResult, questionResult] = await Promise.all([
    db.prepare(
      'SELECT test_id AS id, title, category, time_limit_sec AS timeLimitSec FROM tests ORDER BY rowid',
    ).all(),
    db.prepare(
      `SELECT question_id AS id, test_id, position, text, options_json,
              correct_index AS correctIndex, explanation
       FROM questions ORDER BY test_id, position`,
    ).all(),
  ])
  if (!testResult.results?.length) throw new ApiError(503, 'Базу питань ще не завантажено.')

  const testsById = new Map(
    testResult.results.map((test) => [test.id, { ...test, questions: [] }]),
  )
  for (const question of questionResult.results || []) {
    const test = testsById.get(question.test_id)
    if (!test) continue
    let options
    try {
      options = JSON.parse(question.options_json)
    } catch {
      throw new ApiError(500, 'База питань пошкоджена.')
    }
    test.questions.push({
      id: question.id,
      text: question.text,
      options,
      correctIndex: question.correctIndex,
      ...(question.explanation ? { explanation: question.explanation } : {}),
    })
  }
  return Array.from(testsById.values())
}

async function handleApi(request, env) {
  requireOrigin(request, env)
  const url = new URL(request.url)
  const path = url.pathname

  if (request.method === 'GET' && path === '/api/health') {
    return jsonResponse(request, env, { status: 'ok' })
  }

  if (request.method === 'GET' && path === '/api/access') {
    const user = await authenticate(request, env)
    await registerUser(env.DB, user)
    const isAdmin = isAdminUser(user, env)
    return jsonResponse(request, env, {
      userId: user.id,
      isAdmin,
      hasAccess: isAdmin || await hasAccess(env.DB, user.id),
    })
  }

  if (request.method === 'POST' && path === '/api/access/request') {
    const user = await authenticate(request, env)
    await registerUser(env.DB, user)
    if (await hasAccess(env.DB, user.id)) {
      return jsonResponse(request, env, {
        status: 'approved',
        hasAccess: true,
      })
    }
    const existing = await env.DB.prepare(
      'SELECT status FROM access_requests WHERE telegram_id = ?',
    ).bind(user.id).first()
    const shouldNotify = existing?.status !== 'pending'
    await env.DB.prepare(
      `INSERT INTO access_requests (telegram_id, status, requested_at, resolved_at, resolved_by)
       VALUES (?, 'pending', CURRENT_TIMESTAMP, NULL, NULL)
       ON CONFLICT(telegram_id) DO UPDATE SET
         status = 'pending',
         requested_at = CASE WHEN access_requests.status != 'approved'
                             THEN CURRENT_TIMESTAMP ELSE access_requests.requested_at END,
         resolved_at = NULL,
         resolved_by = NULL`,
    ).bind(user.id).run()
    if (shouldNotify) await notifyOwnerAboutAccessRequest(env, user)
    return jsonResponse(request, env, {
      status: 'pending',
      hasAccess: false,
    })
  }

  if (request.method === 'GET' && path === '/api/questions') {
    const user = await authenticate(request, env)
    await requireUserAccess(env.DB, user, env)
    return jsonResponse(request, env, await getQuestions(env.DB))
  }

  if (request.method === 'GET' && path === '/api/admin/summary') {
    const user = await authenticate(request, env)
    requireAdmin(user, env)
    const [users, grants, requests] = await Promise.all([
      env.DB.prepare('SELECT COUNT(*) AS count FROM app_users').first('count'),
      env.DB.prepare('SELECT COUNT(*) AS count FROM access_grants WHERE active = 1').first('count'),
      env.DB.prepare("SELECT COUNT(*) AS count FROM access_requests WHERE status = 'pending'").first('count'),
    ])
    return jsonResponse(request, env, {
      users,
      grantedUsers: grants,
      pendingRequests: requests,
    })
  }

  if (request.method === 'GET' && path === '/api/admin/access-requests') {
    const user = await authenticate(request, env)
    requireAdmin(user, env)
    const result = await env.DB.prepare(
      `SELECT r.telegram_id AS userId, r.status, r.requested_at AS requestedAt,
              u.first_name AS firstName, u.last_name AS lastName, u.username
       FROM access_requests r
       LEFT JOIN app_users u ON u.telegram_id = r.telegram_id
       WHERE r.status = 'pending'
       ORDER BY r.requested_at DESC
       LIMIT 100`,
    ).all()
    return jsonResponse(request, env, result.results || [])
  }

  const requestDecisionPath = path.match(/^\/api\/admin\/access-requests\/(\d{1,20})$/)
  if (request.method === 'PUT' && requestDecisionPath) {
    const user = await authenticate(request, env)
    requireAdmin(user, env)
    const targetId = requestDecisionPath[1]
    let payload
    try {
      payload = await request.json()
    } catch {
      throw new ApiError(400, 'Некоректне тіло запиту.')
    }
    if (!payload || typeof payload.approved !== 'boolean') {
      throw new ApiError(400, 'Поле approved має бути логічним значенням.')
    }
    await env.DB.prepare(
      `UPDATE access_requests
       SET status = ?, resolved_at = CURRENT_TIMESTAMP, resolved_by = ?
       WHERE telegram_id = ?`,
    ).bind(payload.approved ? 'approved' : 'rejected', user.id, targetId).run()
    await env.DB.prepare(
      `INSERT INTO access_grants (telegram_id, active, granted_by, granted_at, updated_at)
       VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT(telegram_id) DO UPDATE SET
         active = excluded.active,
         granted_by = excluded.granted_by,
         granted_at = CASE WHEN excluded.active = 1
                           THEN CURRENT_TIMESTAMP ELSE access_grants.granted_at END,
         updated_at = CURRENT_TIMESTAMP`,
    ).bind(targetId, payload.approved ? 1 : 0, user.id).run()
    return jsonResponse(request, env, {
      userId: targetId,
      status: payload.approved ? 'approved' : 'rejected',
      hasAccess: payload.approved,
    })
  }

  if (request.method === 'GET' && path === '/api/admin/users') {
    const user = await authenticate(request, env)
    requireAdmin(user, env)
    const query = (url.searchParams.get('q') || '').trim()
    if (query.length > 80) throw new ApiError(400, 'Пошуковий запит задовгий.')
    const pattern = `%${query}%`
    const result = await env.DB.prepare(
      `SELECT u.telegram_id AS userId, u.first_name AS firstName,
              u.last_name AS lastName, u.username,
              u.last_seen_at AS lastSeenAt, COALESCE(g.active, 0) AS hasAccess
       FROM app_users u
       LEFT JOIN access_grants g ON g.telegram_id = u.telegram_id
       WHERE (? = '' OR u.telegram_id LIKE ? OR u.first_name LIKE ?
              OR u.last_name LIKE ? OR u.username LIKE ?)
       ORDER BY u.last_seen_at DESC
       LIMIT 100`,
    ).bind(query, pattern, pattern, pattern, pattern).all()
    const users = (result.results || []).map((row) => ({
      ...row,
      hasAccess: Boolean(row.hasAccess),
    }))
    return jsonResponse(request, env, users)
  }

  if (request.method === 'PUT' && path === '/api/admin/access-by-username') {
    const user = await authenticate(request, env)
    requireAdmin(user, env)

    let payload
    try {
      payload = await request.json()
    } catch {
      throw new ApiError(400, 'Некоректне тіло запиту.')
    }
    if (!payload || typeof payload.granted !== 'boolean') {
      throw new ApiError(400, 'Поле granted має бути логічним значенням.')
    }

    const username = typeof payload.username === 'string'
      ? payload.username.trim().replace(/^@/, '').toLowerCase()
      : ''
    if (!/^[a-z0-9_]{5,32}$/.test(username)) {
      throw new ApiError(400, 'Введи коректний Telegram username.')
    }

    const known = await env.DB.prepare(
      'SELECT telegram_id AS userId FROM app_users WHERE lower(username) = ? LIMIT 1',
    ).bind(username).first()

    if (known?.userId) {
      await env.DB.prepare(
        `INSERT INTO access_grants (telegram_id, active, granted_by, granted_at, updated_at)
         VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         ON CONFLICT(telegram_id) DO UPDATE SET
           active = excluded.active,
           granted_by = excluded.granted_by,
           granted_at = CASE WHEN excluded.active = 1
                             THEN CURRENT_TIMESTAMP ELSE access_grants.granted_at END,
           updated_at = CURRENT_TIMESTAMP`,
      ).bind(known.userId, payload.granted ? 1 : 0, user.id).run()
      await env.DB.prepare(
        'DELETE FROM pending_access_grants WHERE username = ?',
      ).bind(username).run()
      return jsonResponse(request, env, {
        username,
        userId: known.userId,
        hasAccess: payload.granted,
        resolved: true,
      })
    }

    await env.DB.prepare(
      `INSERT INTO pending_access_grants (username, active, granted_by, granted_at, updated_at)
       VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT(username) DO UPDATE SET
         active = excluded.active,
         granted_by = excluded.granted_by,
         updated_at = CURRENT_TIMESTAMP`,
    ).bind(username, payload.granted ? 1 : 0, user.id).run()
    return jsonResponse(request, env, {
      username,
      userId: null,
      hasAccess: payload.granted,
      resolved: false,
    })
  }

  const accessPath = path.match(/^\/api\/admin\/users\/(\d{1,20})\/access$/)
  if (request.method === 'PUT' && accessPath) {
    const user = await authenticate(request, env)
    requireAdmin(user, env)
    const targetId = accessPath[1]
    if (Number(targetId) < 1) throw new ApiError(400, 'Некоректний Telegram ID.')

    let payload
    try {
      payload = await request.json()
    } catch {
      throw new ApiError(400, 'Некоректне тіло запиту.')
    }
    if (!payload || typeof payload.granted !== 'boolean') {
      throw new ApiError(400, 'Поле granted має бути логічним значенням.')
    }

    await env.DB.prepare(
      `INSERT OR IGNORE INTO app_users (telegram_id) VALUES (?)`,
    ).bind(targetId).run()
    await env.DB.prepare(
      `INSERT INTO access_grants (telegram_id, active, granted_by, granted_at, updated_at)
       VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT(telegram_id) DO UPDATE SET
         active = excluded.active,
         granted_by = excluded.granted_by,
         granted_at = CASE WHEN excluded.active = 1
                           THEN CURRENT_TIMESTAMP ELSE access_grants.granted_at END,
         updated_at = CURRENT_TIMESTAMP`,
    ).bind(targetId, payload.granted ? 1 : 0, user.id).run()
    return jsonResponse(request, env, { userId: targetId, hasAccess: payload.granted })
  }

  throw new ApiError(404, 'Маршрут не знайдено.')
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      const origin = request.headers.get('Origin')
      return new Response(null, {
        status: origin && !allowedOrigins(env).includes(origin) ? 403 : 204,
        headers: corsHeaders(request, env),
      })
    }

    try {
      return await handleApi(request, env)
    } catch (error) {
      if (error instanceof ApiError) {
        return jsonResponse(request, env, { detail: error.message }, error.status)
      }
      console.error('Unhandled API error', error)
      return jsonResponse(request, env, { detail: 'Внутрішня помилка сервера.' }, 500)
    }
  },
}
