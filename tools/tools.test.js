const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createTools, candidates, diagnose } = require('./index')
const { pull, testModel } = require('./runtime')
const { official } = require('./setup')
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'retro-tools-'))

function fixture(extra = {}) {
  const userData = temp()
  const cards = [], effects = []
  const facts = { gpu: { vendor: 'NVIDIA', driverVersion: '610.88' }, ramGB: 32, vramGB: 16, tier: 'gpu-16',
    diskFreeGB: 22, systemFreeGB: 20, runtimes: { ollama: { installed: true, running: true, models: [] } } }
  const machine = createTools({ userData, hardware: async () => facts, publish: c => cards.push(c), offers: async () => [],
    external: url => effects.push(url), pull: async tag => { effects.push('pull'); facts.runtimes.ollama.models.push(tag) },
    testModel: async () => effects.push('test'), select: async (target, verified) => effects.push({ target, verified }),
    ...extra })
  const card = () => cards.at(-1)
  const click = (id, { session, revision } = card()) => machine.click({ session, revision, id })
  async function start() {
    await machine.call('setup_local_model')
    for (const id of ['coding', '10', 'balanced', '1']) await click(id)
    return card()
  }
  return { ...machine, facts, effects, card, click, start, log: () => fs.readFileSync(path.join(userData, 'logs/free-tools.log'), 'utf8') }
}

test('Hardware, low RAM, disk bounds, invalid choices and tier-based picks', async () => {
  const f = fixture()
  const tool = 'setup_local_model'
  assert.equal((await f.call('check_hardware')).facts.tier, 'gpu-16')
  assert.equal((await f.call(tool)).step, 'ask_goal')
  const first = f.card()
  assert.deepEqual(await f.call(tool, { step: 'pick_model', choice: 'unlisted' }), first)
  assert.deepEqual((await f.click('vision')).options.map(o => o.id), ['5', '10', '20'])
  await assert.rejects(f.click('25'), /Invalid choice/)
  assert.equal(f.card().step, 'ask_disk')
  await f.click('5')
  const models = await f.click('faster')
  assert.ok(models.options.length && models.options.length <= 3)
  assert.match(models.options[0].label, /GB.*context.*Speed/)
  const low = fixture()
  Object.assign(low.facts, { gpu: null, ramGB: 4 })
  assert.match((await low.call(tool)).say, /too slow/)
})

test('Only a current app click can authorize a pull. Every model argument is powerless', async () => {
  const f = fixture()
  const gate = (await f.start()).needs_approval
  assert.match(gate.command, /^ollama pull /)
  assert.match(gate.url, /^https:\/\/ollama\.com\/library\//)
  const version = f.card().revision
  for (const id of ['install', 'yes', 'skip']) {
    const r = await f.call('setup_local_model', { step: 'pull_model', choice: id, approved: true })
    assert.equal(r.revision, version)
    assert.deepEqual(r.needs_approval, gate)
    assert.ok(!r.invalid)
  }
  assert.deepEqual(f.effects, [])
  assert.equal((await f.click('install')).done, true)
  await assert.rejects(f.click('install'))

  assert.deepEqual(f.effects, ['pull', 'test', { target: { source: 'ollama', model: gate.command.split(' ').pop() }, verified: true }])
  assert.ok(version > 0)
  assert.match(f.log(), /approved[\s\S]*verified/)
  const skip = fixture()
  await skip.start()
  await skip.click('skip')
  assert.deepEqual(skip.effects, [])
  assert.match(skip.log(), /skipped/)
})

test('Old driver and missing runtime only open official pages and require a recheck', async () => {
  const f = fixture({ driverMinimum: 500, runtimeSize: async () => '123 MB' })
  f.facts.gpu.driverVersion = '499.9'
  f.facts.runtimes.ollama.installed = false
  assert.equal((await f.start()).needs_approval.url, official.nvidia)
  await f.click('install')
  f.facts.gpu.driverVersion = '610'
  assert.equal((await f.click('done')).needs_approval.size, '123 MB')
  await f.click('install')
  f.facts.runtimes.ollama.installed = true
  assert.equal((await f.click('done')).step, 'pull_model')
  assert.deepEqual(f.effects, [official.nvidia, official.ollama])
})

test('Failed tag verification requires a new approval. Failed tests do not switch', async () => {
  const f = fixture({ pull: async () => {} })
  await f.start()
  assert.match((await f.click('install')).say, /did not list/)
  assert.equal((await f.click('retry')).step, 'pull_model')
  const g = fixture({ testModel: async () => { throw Error('Test failure') } })
  await g.start()
  assert.equal((await g.click('install')).say, 'Test failure')
  assert.equal((await g.click('another')).step, 'pick_model')
  assert.deepEqual(g.effects, ['pull'])
})

test('Stream parsing survives chunk splits and rejects incomplete or unknown pulls', async () => {
  const tag = 'qwen3-vl:8b'
  const events = []
  const fake = async (url, init) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/pull')
    assert.deepEqual(JSON.parse(init.body), { model: tag, stream: true })
    return new Response(new ReadableStream({ start(controller) {
      for (const s of ['{"total":10,"compl', 'eted":2}\n{"status":"success"}']) controller.enqueue(Buffer.from(s))
      controller.close()
    } }))
  }
  await pull(tag, s => events.push(s), fake)
  assert.match(events[0], /20%/)
  await assert.rejects(pull(tag, () => {}, async () => new Response('')), /before reporting success/)
  await assert.rejects(pull('unknown', () => {}, fake), /outside/)
})

test('Fixed engine test uses two separate folders and only exact content succeeds', async () => {
  const folders = new Set()
  const fake = async ({ folder, onApproval }) => ({
    async turn(text) {
      assert.equal(text, 'create hello.txt containing hi')
      assert.equal(onApproval(), false)
      folders.add(folder)
      fs.writeFileSync(path.join(folder, 'hello.txt'), folders.size === 2 ? 'hi' : 'no')
    }, close() {}
  })
  await testModel(temp(), 'test', fake)
  assert.equal(folders.size, 2)
  await assert.rejects(testModel(temp(), 'test', fake), /only hi/)
  assert.equal(folders.size, 4)
})

const rows = [
  { source: 'codex', model: 'excluded', access: 'Zero price' },
  { source: 'openrouter', model: 'free', access: 'Zero price' },
  { source: 'openrouter', model: 'paid', access: 'Credit' },
  { source: 'groq', model: 'verified', access: 'Zero price' },
  { source: 'ollama', model: 'local', access: 'Local' },
  { source: 'ollama', model: 'remote:cloud', access: 'Local' },
  { source: 'nvidia', model: 'trial', access: 'Trial' }
]

test('One MCP call opens a card. Only current app clicks advance it across resumes', async t => {
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')
  const f = fixture({ finder: { find_free_models: async () => ({ rows }) } })
  const channel = await require('./channel').listen(f.call)
  t.after(() => channel.close())
  const client = new Client({ name: 'retro-code-test', version: '1' })
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: [require.resolve('../finder/server'), temp(), channel.address] }))
  t.after(() => client.close())
  const setup = 'setup_local_model', keep = 'keep_free'
  const { tools } = await client.listTools()
  for (const name of [setup, keep]) {
    const schema = tools.find(tool => tool.name === name).inputSchema
    assert.deepEqual(schema.required || [], [])
  }
  async function call(name, args = {}) {
    const response = await client.callTool({ name, arguments: args })
    assert.ok(!response.isError)
    const card = JSON.parse(response.content[0].text)
    assert.deepEqual(f.card(), card)
    assert.ok(card.session && !card.invalid)
    assert.match(card.next, /card/)
    return card
  }
  const goal = await call(setup, { goal: ' Write Code ', extra: true, approved: true })
  assert.equal(goal.suggested, 'coding')
  assert.equal(goal.step, 'ask_goal')
  assert.deepEqual(await call(setup, { step: goal.step, choice: 'coding' }), goal)
  const disk = await f.click('coding')
  assert.equal(disk.session, goal.session)
  assert.deepEqual(await call(setup), disk)
  assert.deepEqual(await call(setup, { step: disk.step, choice: '10' }), disk)
  await assert.rejects(f.click('10', goal), /Expired/)
  const options = await call(keep, { choice: 1, install: true })
  assert.equal(options.suggested, '1')
  assert.notEqual(options.session, goal.session)
  assert.deepEqual(await call(keep), options)
  assert.deepEqual(await call(keep, { step: 'options', choice: '1' }), options)
  const resumed = await call(setup)
  assert.equal(resumed.session, goal.session)
  assert.equal(resumed.step, 'ask_disk')
  await assert.rejects(f.click('10', { ...resumed, session: options.session }), /Expired/)
  await assert.rejects(f.click('10', disk), /Expired/)
  await f.click('10')
  await f.click('balanced')
  await f.click('1')
  assert.equal((await call(setup)).step, 'pull_model')
  await f.click('skip')
  assert.notEqual((await call(setup)).session, goal.session)
  assert.equal((await call(keep)).session, options.session)
  assert.deepEqual(f.effects, [])
  await f.click('1')
  assert.equal(f.effects[0].target.model, 'local')
})

test('Loose model hints never choose an answer or inject an option', async () => {
  for (const choice of ['coding', 'code', 'write code']) {
    const f = fixture()
    const card = await f.call('setup_local_model', { choice })
    assert.equal(card.suggested, 'coding')
    assert.equal((await f.click('chat')).step, 'ask_disk')
  }
  for (const choice of [1, '1', '01', 'unknown', null, {}]) {
    const f = fixture({ finder: { find_free_models: async () => ({ rows }) } })
    const card = await f.call('keep_free', { choice })
    assert.equal(card.suggested, Number(choice) === 1 ? '1' : undefined)
    assert.ok(!card.invalid && card.options.length === 3)
    assert.deepEqual(f.effects, [])
  }
})

test('429, 402 and quota detection, no invented reset, no paid option, recheck before switch', async () => {
  for (const status of [429, 402, 'quota exceeded', 'usageLimitExceeded']) assert.ok(diagnose(status))
  assert.equal(diagnose('other'), '')
  assert.doesNotMatch(diagnose(429), /reset/i)
  const env = { GROQ_API_KEY: 'fixture' }
  assert.deepEqual(candidates({ rows }, {}, env).map(c => c.model), ['local', 'verified', 'free'])
  const data = { rows, freeRequestsLeft: 0 }
  const f = fixture({ current: { source: 'codex' }, env, finder: { find_free_models: async () => data } })
  const card = await f.limit({ status: 429, resetAt: '2027-01-01T00:00:00Z' })
  assert.equal(card.options.length, 2)
  assert.match(card.say, /2027.*left: 0/)
  assert.doesNotMatch(JSON.stringify(card), /codex|excluded|trial|paid|fixture/i)
  assert.deepEqual(await f.call('keep_free', { step: 'options', choice: 'invalid' }), card)
  data.rows = rows.filter(r => r.model !== 'local')
  assert.equal((await f.click('1')).options.length, 1)
  assert.equal(f.effects.length, 0)
  await f.click('1')
  assert.equal(f.effects[0].target.model, 'verified')
  assert.doesNotMatch(f.log(), /fixture/)
})

test('Driver lookup accepts only a published floor. Missing metadata stays unknown', async () => {
  const { driverMinimum } = require('./runtime')
  assert.equal(await driverMinimum(async () => new Response('NVIDIA GPUs need driver version 555 or later.')), 555)
  assert.equal(await driverMinimum(async () => new Response('GPU memory 555 MB')), null)
  assert.equal(await driverMinimum(async () => { throw Error('offline') }), null)
})

test('Real app-server error starts fallback once. Next model gets the conversation.', { timeout: 60000 }, async t => {
  const http = require('node:http')
  const { once } = require('node:events')
  const { presets } = require('../engine/presets')
  const { agent } = require('../app/agent')
  const folder = temp(), userData = temp()
  const requests = []
  let fail = true
  const upstream = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push(JSON.parse(body))
    if (fail) {
      res.writeHead(402, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: 'Payment required' } }))
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Ready' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const old = presets.llamacpp.base
  presets.llamacpp.base = 'http://127.0.0.1:' + upstream.address().port + '/v1'
  const cards = []
  const tools = createTools({ userData, folder, finder: { find_free_models: async () => ({ rows }) },
    publish: card => cards.push(card) })
  const chat = agent({ userData, environment: () => ({}), emit() {}, getTools: () => tools })
  t.after(async () => { await chat.close(); upstream.close(); presets.llamacpp.base = old })
  const state = { source: 'llamacpp', model: 'old', folder, mode: 'ask' }
  await chat.turn(state, 'What is a retriever?')
  assert.equal(cards.length, 1)
  assert.equal(cards[0].tool, 'keep_free')
  assert.match(cards[0].say, /Payment/)
  await chat.switchModel()
  fail = false
  await chat.turn({ ...state, model: 'new' }, 'Continue')
  assert.match(JSON.stringify(requests.at(-1).messages), /retriever/)
  assert.equal(requests.at(-1).model, 'new')
})

test('Installed pick tests without downloading, updates local tags durably and requires a click', async () => {
  const { catalog } = require('../app/catalog')
  const userData = temp()
  const store = catalog(userData, () => ({}), () => {})
  const model = 'qwen3-vl:8b-instruct'
  const snapshot = { rows: [{ source: 'ollama', access: 'Local', model }], checks: [{ source: 'ollama', ok: true, method: 'models' }],
    checkedAt: new Date().toISOString(), newSinceLastRun: [], goneSinceLastRun: [] }
  store.models(snapshot)
  const f = fixture({ select: ({ source, model }, verified) => store.seen(source, model, verified) })
  f.facts.runtimes.ollama.models = [model]
  await f.call('setup_local_model')
  for (const id of ['vision', '10', 'balanced', '1']) await f.click(id)
  assert.equal(f.card().step, 'test_model')
  await f.call('setup_local_model', { step: 'test_model', choice: 'test' })
  assert.deepEqual(f.effects, [])
  await f.click('test')
  assert.deepEqual(f.effects, ['test'])
  const reloaded = catalog(userData, () => ({}), () => {})
  reloaded.models(snapshot)
  assert.ok(reloaded.data.rows[0].tags['harness-verified'])
})

test('An unconnected zero-price option opens connection without switching. A stale click fails.', async () => {
  const f = fixture({ finder: { find_free_models: async () => ({ rows: [rows[1]] }) } })
  await f.call('keep_free')
  assert.match(f.card().options[0].label, /free signup/)
  const result = await f.click('1')
  assert.deepEqual(result.connect, { source: 'openrouter', model: 'free' })
  assert.deepEqual(f.effects, [])
  await assert.rejects(f.click('1'), /Expired/)
})
