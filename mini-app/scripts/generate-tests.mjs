import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const miniAppDir = path.resolve(scriptDir, '..')
const parserDir = path.resolve(miniAppDir, '..', 'backend', 'pdf-parser')
const outputPath = path.resolve(miniAppDir, 'src', 'data', 'tests.json')
const pdfParseModule = path.resolve(parserDir, 'node_modules', 'pdf-parse', 'dist', 'pdf-parse', 'esm', 'index.js')
const { PDFParse } = await import(pathToFileURL(pdfParseModule).href)

function extractQuestions(text, bookletNumber) {
  const normalized = text.replace(/\r/g, '')
  const questionStarts = [...normalized.matchAll(/(?:^|\n)\s*(\d{1,3})\s*[.,]\s+/g)]
    .filter((match) => Number(match[1]) >= 1 && Number(match[1]) <= 200)
  const questions = []

  for (let index = 0; index < questionStarts.length; index += 1) {
    const start = questionStarts[index]
    const next = questionStarts[index + 1]
    let block = normalized.slice(start.index + start[0].length, next ? next.index : normalized.length).trim()
    block = block.replace(/\s*--\s*\d+\s+of\s+\d+\s*--\s*/g, ' ').trim()

    const optionPattern = /(?:^|[ \n])([A-EАЕВСDЕ])\.\s+/gu
    const optionsFound = [...block.matchAll(optionPattern)]
    if (optionsFound.length < 2) continue

    const questionText = block.slice(0, optionsFound[0].index).replace(/\s+/g, ' ').trim()
    const options = []
    let correctIndex = 0

    for (let optionIndex = 0; optionIndex < optionsFound.length; optionIndex += 1) {
      const option = optionsFound[optionIndex]
      const optionStart = option.index + option[0].length
      const optionEnd = optionIndex + 1 < optionsFound.length
        ? optionsFound[optionIndex + 1].index
        : block.length
      let optionText = block.slice(optionStart, optionEnd).replace(/\s+/g, ' ').trim()
      const isCorrect = optionText.includes('*')
      optionText = optionText.replace(/\*+\s*$/, '').replace(/\*+/g, '').trim()
      if (!optionText) continue
      if (isCorrect) correctIndex = options.length
      options.push(optionText)
    }

    if (questionText && options.length >= 2) {
      questions.push({
        id: `booklet-${bookletNumber}-q-${String(Number(start[1])).padStart(3, '0')}`,
        text: questionText,
        options,
        correctIndex,
      })
    }
  }

  return questions
}

const verifiedBooklets = [1, 4]
const tests = []
for (const bookletNumber of verifiedBooklets) {
  const pdfPath = path.join(parserDir, `test${bookletNumber}.pdf`)
  const parser = new PDFParse({ data: fs.readFileSync(pdfPath) })
  const result = await parser.getText()
  await parser.destroy()

  const questions = extractQuestions(result.text, bookletNumber)
  const markedAnswerCount = (result.text.match(/\*/g) || []).length
  if (markedAnswerCount !== questions.length) {
    throw new Error(`Буклет ${bookletNumber}: не вдалося перевірити всі ключі відповідей.`)
  }
  tests.push({
    id: `booklet-${bookletNumber}`,
    title: `ЄДКІ — Буклет ${bookletNumber}`,
    category: 'Медсестринство',
    timeLimitSec: 9000,
    questions,
  })
  console.log(`test${bookletNumber}: ${questions.length} питань`)
}

fs.writeFileSync(outputPath, `${JSON.stringify(tests, null, 2)}\n`, 'utf8')
console.log(`Збережено ${tests.reduce((sum, test) => sum + test.questions.length, 0)} питань у ${outputPath}`)
