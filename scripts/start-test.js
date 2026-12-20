const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { spawn, spawnSync } = require('node:child_process')
const { once } = require('node:events')
const { cleanEnv, temp, attach } = require('./windows')

async function test() {
  const base = temp('start')
  const root = path.resolve(__dirname, '..')
  const cwd = path.join(base, 'RETRO CODE source')
  const env = cleanEnv()
  fs.cpSync(root, cwd, { recursive: true, filter: file =>
    !['.git', 'node_modules', 'dist', '.runtime'].includes(path.basename(file)) && !path.basename(file).startsWith('.env') })
  assert.equal(spawnSync('where.exe', ['node.exe'], { cwd, env, windowsHide: true }).status, 1)
  console.log('PASS Fresh copy without Node on PATH', cwd)
  const lock = path.join(cwd, 'node_modules/.package-lock.json')
  let installed
  for (const run of ['first', 'second']) {
    const profile = path.join(base, run)
    const start = performance.now()
    const child = spawn(process.env.ComSpec, ['/d', '/c', '.\\START-RETRO-CODE.cmd', '--remote-debugging-port=0',
      '--user-data-dir=' + profile], { cwd, env, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true })
    const closed = once(child, 'exit')
    const page = await attach(child, profile, 600000)
    try {
      const seconds = ((performance.now() - start) / 1000).toFixed(1)
      assert.equal(await page.title(), 'RETRO CODE')
      assert.ok(fs.existsSync(path.join(cwd, '.runtime/ready')))
      assert.ok(fs.readdirSync(path.join(cwd, '.runtime/node'), { recursive: true }).some(f => f.endsWith('node.exe')))
      if (installed) assert.equal(fs.statSync(lock).mtimeMs, installed)
      installed = fs.statSync(lock).mtimeMs
      console.log('PASS', run, 'launch to rendered setup in', seconds, 'seconds')
    } finally { await page.close() }
    assert.equal((await closed)[0], 0)
  }
}
test().catch(e => { console.error('FAIL START', e.message.slice(0, 500)); process.exitCode = 1 })
