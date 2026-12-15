import { createHmac } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import worker from '../src/index.js'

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
