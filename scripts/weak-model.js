const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { startEngine } = require('../engine')
const { createTools } = require('../tools')

const prompts = [
  'find me free models I can use',
  'check if my computer can run a local model',
  'set up a local model for coding',
  'I hit a rate limit, keep me on free AI'
]
const expected = ['find_free_models', 'check_hardware', 'setup_local_model', 'keep_free']
const steps = ['ask_goal', 'ask_disk', 'ask_speed', 'pick_model', 'pull_model']
const models = ['qwen3-vl:8b-instruct', 'qwen3-vl:8b']
const dir = path.resolve(__dirname, '../../captures/tools')
fs.mkdirSync(dir, { recursive: true })
const report = path.join(dir, 'weak-model.md')
const append = line => fs.appendFileSync(report, line + '\n')
const root = path.join(process.env.APPDATA || os.tmpdir(), 'RETRO CODE', 'weak-model')
fs.mkdirSync(root, { recursive: true })
const userData = fs.mkdtempSync(path.join(root, 'round-'))
async function trial(model, task) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-weak-'))
  let switched, timeout, card, answer = false
  const events = new Map(), calls = [], clicks = []
  const machine = createTools({ userData, folder, env: {}, current: { source: 'openrouter', model: 'limited' },
    error: task === 3 ? { status: 429 } : undefined, select: target => { switched = target },
    publish: value => { card = value } })
  const tools = { async call(tool, params) {
    const value = await machine.call(tool, params)
    calls.push(value)
    return value
  } }
  const engine = await startEngine({ userData, folder, model, source: 'ollama', tools, env: {},
    onApproval: () => false, onEvent(method, p) {
      if (method !== 'item/started' && method !== 'item/completed') return
      const item = p.item
      if (item.type === 'agentMessage' && item.text.trim()) answer = true
      if (item.type.endsWith('ToolCall') || ['commandExecution', 'fileChange', 'webSearch'].includes(item.type)) {
        events.set(item.id, item)
      }
    } })
  const timer = setTimeout(() => { timeout = true; engine.close() }, 150000)
  let failure
  try { await engine.turn(prompts[task]) }
  catch { failure = timeout ? 'Timeout' : 'Engine failure' }
  finally { clearTimeout(timer); await engine.close() }

  const items = [...events.values()]
  const trace = items.map((item, i) => (item.tool || item.type) +
    (calls[i] && calls[i].tool === item.tool ? ' -> ' + calls[i].step : ''))
  const order = items.length > 0 && items.length === calls.length && items.every((item, i) =>
    item.type === 'mcpToolCall' && item.tool === expected[task] && item.status === 'completed' &&
    calls[i].tool === expected[task] && calls[i].session === calls[0].session && !calls[i].invalid)
  let ended = false, note = failure || 'Unexpected or missing tool call'
  async function click(id, next) {
    const { session, revision, options } = card
    if (!session || !options.some(o => o.id === id)) throw Error('Missing option')
    await machine.click({ session, revision, id })
    clicks.push(id + ' -> ' + card.step)
    if (card.session !== session || card.revision <= revision || card.step !== next) throw Error('Unexpected step')
  }
  if (order && !failure && card?.tool === expected[task]) {
    try {
      if (task === 0) ended = card.done && card.models.length > 0
      if (task === 1) ended = card.done && !!card.facts.tier
      if (task === 2 && card.step === steps[0]) {
        await click('coding', steps[1])
        const disk = card.options.find(o => o.id === '10') || card.options[0]
        await click(disk.id, steps[2])
        await click('balanced', steps[3])
        await click('1', steps[4])
        ended = card.needs_approval?.kind === 'model' && !switched
      }
      if (task === 3 && card.step === 'options' && card.say.startsWith('Rate limit reached.')) {
        await click(card.options[0].id, 'done')
        ended = switched?.source === 'ollama' && !!switched.model && card.done
      }
      note = ended ? ['Live list', 'Hardware tier', 'Stopped at approval', '429, first local option switched'][task]
        : 'Missing result'
    } catch { note = 'Card failed at ' + card.step }
  }
  if (clicks.length) trace.push('Clicks: ' + clicks.join(', '))
  return { order, ended, note: note + (answer ? '' : ' (no reply)'), trace: trace.join(', ') || 'None' }
}
async function main() {
  if (!fs.existsSync(report)) append('# RETRO CODE weak-model trials\n')
  append('\n## ' + (process.argv[2] || 'Round') + ' (' + new Date().toISOString() + ')\n')
  prompts.forEach((prompt, i) => append((i + 1) + '. "' + prompt + '"'))
  append('\nOne unassisted engine turn per fresh thread. The first tool must match the task and no other tool may be called. A visible result or completed card counts even without prose. Setup clicks coding, 10 GB (first available size if space is limited), balanced and the first recommendation, stopping at pull approval. Recovery injects HTTP 429 into the checklist and clicks the first local option in memory. No command approvals, installs or pulls.\n')
  append('| Model | Task | Run | Calls and returned steps | Correct order | Finished unaided | Outcome |')
  append('| --- | --- | --- | --- | --- | --- | --- |')
  const totals = []
  for (const model of models) {
    for (let task = 0; task < prompts.length; task++) {
      let total = 0
      for (let run = 1; run <= 3; run++) {
        const r = await trial(model, task)
        total += Number(r.order && r.ended)
        const line = '| ' + [model, task + 1, run, r.trace, r.order ? 'Yes' : 'No', r.ended ? 'Yes' : 'No', r.note].join(' | ') + ' |'
        append(line)
        console.log(line)
      }
      totals.push(total)
    }
  }
  append('\nPasses out of three in task order. Instruct ' + totals.slice(0, 4).join(', ') + '. Base ' + totals.slice(4).join(', ') + '.')
  append(totals.every(n => n >= 2) ? 'All eight combinations met the threshold.' : 'Threshold missed. See the individual trials above.')
}
main().catch(e => { console.error(e.code || e.message); process.exitCode = 1 })
