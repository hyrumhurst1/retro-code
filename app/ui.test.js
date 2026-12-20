const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs/promises')
const os = require('node:os')
const http = require('node:http')
const { once } = require('node:events')
const { merge, tagged } = require('./catalog')
const { read, review, inside } = require('./workspace')
const { reader } = require('./agent')
const { writeFile } = require('../engine/tools')
const { presets } = require('../engine/presets')
const temp = () => fs.mkdtemp(path.join(os.tmpdir(), 'retro-ui-')).then(dir => fs.realpath(dir))

test('Confirmed models retain seen state, move to ended, then return with a new date', () => {
  const list = []
  const update = (date, ids) => merge(list, 'provider', ids, date, 'zero price', { name: 'Catalog' })
  update('01', ['one'])
  const row = list[0].models[0]
  assert.equal(row.new, true)
  row.new = false
  update('02', ['one', 'two'])
  assert.equal(row.new, false)
  update('03', ['two'])
  assert.equal(row.ended, '03')
  update('04', ['one', 'two'])
  assert.equal(row.date, '04')
  assert.equal(row.new, true)
  assert.equal(list[0].models.length, 2)
})
test('Tag evidence distinguishes a listed capability from a successful app tool call', () => {
  const row = { source: 'ollama', model: 'qwen3-vl:8b-instruct' }
  const key = row.source + '/' + row.model
  assert.ok(tagged(row, {}).tags.vision.field)
  assert.equal(tagged(row, {}).tags['harness-verified'], undefined)
  assert.match(tagged(row, { [key]: 'today' }).tags['harness-verified'].field, /today/)
})
test('Workspace approval gate refuses uncertain paths, linked files, pipelines and scripts', async () => {
  const root = await temp()
  await writeFile(root, 'good.txt', 'safe')
  assert.ok(await inside(root, 'Get-Content good.txt'))
  assert.ok(await inside(root, 'echo hello'))
  for (const command of ['cat ../outside', 'cat .env', 'Get-Content C:\\outside', 'ls; pwd', 'ls | more', 'node script.js']) {
    assert.equal(await inside(root, command), false)
  }
  await fs.link(path.join(root, 'good.txt'), path.join(root, 'link'))
  await assert.rejects(read(root, 'link'))
  await assert.rejects(read(root, '../outside'))
  assert.equal(await inside(root, 'cat link'), false)
})
test('Diff review groups repeated edits, keeps independently, restores bytes and detects concurrent edits', async () => {
  const root = await temp(), changes = review(root)
  const name = 'a.txt'
  await writeFile(root, name, 'first\r\nsecond\r\n')
  await changes.edit(await writeFile(root, name, 'updated\n'))
  await changes.edit(await writeFile(root, name, 'again\n'))
  await changes.edit(await writeFile(root, 'b.txt', 'kept'))
  assert.equal(changes.view().length, 2)
  await changes.decide('b.txt', false)
  await changes.decide(name, true)
  assert.equal(await read(root, name), 'first\r\nsecond\r\n')
  assert.equal(await read(root, 'b.txt'), 'kept')
  await changes.edit(await writeFile(root, name, 'model edit'))
  await writeFile(root, name, 'external edit')
  await assert.rejects(changes.decide(name, true))
  assert.equal(await read(root, name), 'external edit')
})
test('Read only uses a real restricted app-server thread and exposes no write or command tools', { timeout: 60000 }, async t => {
  const folder = await temp(), userData = await temp()
  const names = []
  const upstream = http.createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    names.push(...JSON.parse(raw).tools.map(t => t.function.name))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Ready' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const old = presets.llamacpp.base
  presets.llamacpp.base = 'http://127.0.0.1:' + upstream.address().port + '/v1'
  t.after(() => { upstream.close(); presets.llamacpp.base = old })
  const engine = await reader({ folder, userData, source: 'llamacpp', model: 'test-model', env: {}, onEvent() {} })
  t.after(() => engine.close())
  await engine.turn('What can you read?')
  assert.ok(names.includes('read_file'))
  assert.ok(!names.some(name => /^(write_file|run_command|exec_command|shell|apply_patch)$/.test(name)))
})
test('App never invokes credit or purchase methods and contains no forbidden visual effects', async () => {
  const forbidden = ['account/rateLimitResetCredit' + '/consume', 'account/sendAddCredits' + 'NudgeEmail']
  for (const file of await fs.readdir(__dirname, { recursive: true })) {
    if (!/\.(js|html|css|svg)$/.test(file)) continue
    const text = await fs.readFile(path.join(__dirname, file), 'utf8')
    assert.ok(!forbidden.some(method => text.includes(method)), file)
    if (/\.css$/.test(file)) assert.doesNotMatch(text, /gradient\(|blur\(|glow|\.pxtile/i)
    assert.doesNotMatch(text, /\u2014/)
  }
})

test('Approved command edits are included in review and can be undone', async () => {
  const root = await temp(), changes = review(root)
  await writeFile(root, 'page.html', 'before')
  await changes.beforeCommand()
  await fs.writeFile(path.join(root, 'page.html'), 'after')
  assert.equal(await changes.afterCommand(), true)
  assert.equal(changes.view().length, 1)
  await changes.decide(null, true)
  assert.equal(await read(root, 'page.html'), 'before')
})

