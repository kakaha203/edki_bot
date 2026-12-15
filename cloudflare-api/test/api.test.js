import { createHmac } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import worker, { notifyOwnerAboutAccessRequest } from '../src/index.js'

const botToken = 'test-bot-token'

function signedInitData(userId) {
  const fields = new Map([
    ['auth_date', String(Math.floor(Date.now() / 1000))],
    ['user', JSON.stringify({ id: userId, first_name: 'Test' })],
  ])
  const dataCheckString = Array.from(fields.entries())
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n')
  const secretKey = createHmac('sha256', 'WebAppData').update(botToken).digest()
  fields.set('hash', createHmac('sha256', secretKey).update(dataCheckString).digest('hex'))
  return new URLSearchParams(fields).toString()
}

test('returns normalized D1 questions as the Mini App test shape', async () => {
  const db = {
    prepare(sql) {
      return {
        async first() {
          return null
        },
        bind() {
          return this
        },
        async run() {
          return { success: true }
        },
        async all() {
          if (sql.includes('FROM tests')) {
            return {
              results: [{
                id: 'test-1',
                title: 'Sample test',
                category: 'Sample',
                timeLimitSec: 900,
              }],
            }
          }
          return {
            results: [{
              id: 'question-1',
              test_id: 'test-1',
              text: 'Question?',
              options_json: '["Yes","No"]',
              correctIndex: 1,
              explanation: 'No is correct.',
            }],
          }
        },
      }
    },
  }
  const request = new Request('https://api.example.com/api/questions', {
    headers: { 'X-Telegram-Init-Data': signedInitData('665930566') },
  })

  const response = await worker.fetch(request, {
    ALLOWED_ORIGINS: '',
    ADMIN_TELEGRAM_ID: '665930566',
    BOT_TOKEN: botToken,
    DB: db,
  })

  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), [{
    id: 'test-1',
    title: 'Sample test',
    category: 'Sample',
    timeLimitSec: 900,
    questions: [{
      id: 'question-1',
      text: 'Question?',
      options: ['Yes', 'No'],
      correctIndex: 1,
      explanation: 'No is correct.',
    }],
  }])
})

test('sends an HTML Telegram notification to the configured owner', async () => {
  const originalFetch = globalThis.fetch
  let sentUrl = ''
  let sentPayload = null
  globalThis.fetch = async (url, init) => {
    sentUrl = String(url)
    sentPayload = JSON.parse(init.body)
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }
  try {
    await notifyOwnerAboutAccessRequest({
      BOT_TOKEN: 'test-bot-token',
      ADMIN_TELEGRAM_ID: '665930566',
    }, {
      id: '123456',
      firstName: 'Ivan',
      lastName: 'Test',
      username: 'ivan_test',
    })
  } finally {
    globalThis.fetch = originalFetch
  }

  assert.equal(sentUrl, 'https://api.telegram.org/bottest-bot-token/sendMessage')
  assert.equal(sentPayload.chat_id, '665930566')
  assert.equal(sentPayload.parse_mode, 'HTML')
  assert.match(sentPayload.text, /Новий запит на доступ/)
  assert.match(sentPayload.text, /ivan_test/)
  assert.match(sentPayload.text, /123456/)
})
