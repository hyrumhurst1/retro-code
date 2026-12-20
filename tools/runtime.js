const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { startEngine } = require('../engine')
const models = require('../app/recommender/recommended-local-models.json')

// The shipped model table does not specify a driver floor. Only accept an
// explicit NVIDIA requirement from Ollama, never a model-supplied version.
async function driverMinimum(fetchImpl = fetch) {
  try {
    const res = await fetchImpl('https://docs.ollama.com/gpu.md', {
      signal: AbortSignal.timeout(4000), redirect: 'error'
    })
    if (res.ok) {
      const doc = (await res.text()).replace(/[*_`]/g, '')
      const match = doc.match(/NVIDIA[^\n]{0,240}?driver\s+(?:version\s+)?(\d{3}(?:\.\d+)?)(?:\+|\s+or\s+(?:higher|newer|later))/i)
      if (match) return Number(match[1])
    }
  } catch { /* Local setup can still run offline. */ }
  return null
}

async function runtimeSize() {
  const file = { win32: 'OllamaSetup.exe', darwin: 'Ollama.zip' }[process.platform]
  if (!file) return
  try {
    const res = await fetch('https://ollama.com/download/' + file, {
      method: 'HEAD', signal: AbortSignal.timeout(5000)
    })
    const bytes = Number(res.headers.get('content-length'))
    if (res.ok && bytes > 0) return Math.ceil(bytes / 1e6) + ' MB'
  } catch { /* Leave the size explicitly unknown if metadata is unavailable. */ }
}

async function pull(tag, progress, fetchImpl = fetch) {
  if (!models.some(m => m.tag === tag)) throw Error('Model outside the local table.')
  const res = await fetchImpl('http://127.0.0.1:11434/api/pull', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3600000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: tag, stream: true })
  })
  if (!res.ok) throw Error('Ollama pull returned HTTP ' + res.status)
  let buffer = '', success = false, last
  function line(text) {
    if (!text.trim()) return
    const row = JSON.parse(text)
    if (row.error) throw Error(row.error)
    success = row.status === 'success'
    const message = row.total > 0 && Number.isFinite(row.completed)
      ? 'Downloading ' + tag + ' / layer ' + Math.floor(100 * row.completed / row.total) + '%'
      : row.status
    if (message && message !== last) progress(last = message)
  }
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    const lines = (buffer + chunk).split('\n')
    buffer = lines.pop()
    for (const text of lines) line(text)
  }
  line(buffer)
  if (!success) throw Error('Ollama stopped before reporting success.')
}

async function testModel(userData, model, start = startEngine) {
  let failure
  for (let attempt = 0; attempt < 2; attempt++) {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'retro-hello-'))
    let engine, timer
    try {
      engine = await start({ folder, userData: path.join(userData, 'local-test'), model,
        source: 'ollama', env: {}, onApproval: () => false })
      timer = setTimeout(() => engine.close(), 120000)
      await engine.turn('create hello.txt containing hi')
      const file = path.join(folder, 'hello.txt')
      const info = await fs.lstat(file)
      if (!info.isFile() || info.nlink !== 1 || info.size > 4 ||
          !/^hi(?:\r?\n)?$/.test(await fs.readFile(file, 'utf8'))) throw Error('hello.txt must contain only hi.')
      return
    } catch (error) { failure = error }
    finally { clearTimeout(timer); await engine?.close() }
  }
  throw failure
}
module.exports = { testModel, pull, runtimeSize, driverMinimum }
