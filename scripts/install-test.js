const path = require('node:path')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const { once } = require('node:events')
const { fileURLToPath } = require('node:url')
const { cleanEnv, temp, launch, attach } = require('./windows')
const { version } = require('../package.json')
const dist = path.resolve(__dirname, '../dist')
const dir = temp('install')
const install = path.join(dir, 'install')
let step
function pass() { console.log('PASS', step) }
function copy(name) {
  step = 'Copy ' + name
  const file = path.join(dir, name)
  fs.copyFileSync(path.join(dist, name), file, fs.constants.COPYFILE_EXCL)
  pass()
  return file
}
async function check(kind, exe) {
  const profile = path.join(dir, kind)
  step = kind + ' launch'
  const app = await launch(exe, profile)
  try {
    const page = await app.firstWindow({ timeout: 30000 })
    assert.equal(await page.title(), 'RETRO CODE')
    pass()
    step = kind + ' first screen'
    await page.locator('.checks').waitFor({ timeout: 20000 })
    assert.ok(fs.existsSync(path.join(profile, 'retro-code-demo/index.html')))
    pass()
    step = kind + ' Find free'
    await page.locator('.nav[data-v=free]').click()
    await page.locator('.hero [data-do=scan]').waitFor({ timeout: 10000 })
    pass()
    step = kind + ' bundled engine and Finder'
    const { binary, resources } = await app.evaluate(() => ({ binary: process.execPath, resources: process.resourcesPath }))
    const root = path.join(resources, 'app.asar.unpacked')
    const options = { env: { ...cleanEnv(), ELECTRON_RUN_AS_NODE: '1', CODEX_HOME: path.join(profile, 'codex-home') },
      encoding: 'utf8', windowsHide: true, timeout: 20000, stdio: 'pipe' }
    const cli = path.join(root, 'node_modules/@openai/codex/bin/codex.js')
    assert.match(execFileSync(binary, [cli, '--version'], options), /0\.179\.0/)
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version } } }) + '\n'
    const reply = execFileSync(binary, [path.join(root, 'finder/server.js'), profile], { ...options, input })
    assert.match(reply, /retro-code-tools/)
    pass()
    step = kind + ' quit'
  } finally { await app.close() }
  pass()
}
async function test() {
  console.log('Test directory', dir)
  step = 'Check both artifacts and guard existing installations'
  fs.accessSync(path.join(dist, 'RETRO-CODE-' + version + '-portable.exe'))
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `
    $ErrorActionPreference = 'Stop'
    if (Test-Path 'HKCU:\\Software\\14b2d1b1-057d-5e9a-aa08-22207b14b14f') { throw 'A per-user install already exists.' }
    foreach ($location in 'DesktopDirectory','Programs') {
      if (Test-Path (Join-Path ([Environment]::GetFolderPath($location)) 'RETRO CODE.lnk')) { throw 'A shortcut already exists.' }
    }
  `], { windowsHide: true })
  pass()
  const setup = copy('RETRO-CODE-Setup-' + version + '.exe')
  step = 'Silent per-user install'
  execFileSync(setup, ['/S', '/D=' + install], { windowsHide: true, windowsVerbatimArguments: true, timeout: 180000, env: cleanEnv() })
  const exe = path.join(install, 'RETRO CODE.exe')
  assert.ok(fs.existsSync(exe))
  pass()
  step = 'Desktop and Start menu shortcuts'
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `
    $shell = New-Object -ComObject WScript.Shell
    foreach ($location in 'DesktopDirectory','Programs') {
      $link = Join-Path ([Environment]::GetFolderPath($location)) 'RETRO CODE.lnk'
      if ($shell.CreateShortcut($link).TargetPath -ne $env:TEST_EXE) { throw 'Incorrect shortcut.' }
    }
  `], { windowsHide: true, env: { ...cleanEnv(), TEST_EXE: exe } })
  pass()
  await check('installed', exe)
  const portable = copy('RETRO-CODE-' + version + '-portable.exe')
  const profile = path.join(dir, 'portable')
  step = 'Portable launch and first screen'
  const child = spawn(portable, ['--remote-debugging-port=0', '--user-data-dir=' + profile],
    { env: cleanEnv(), windowsHide: true, stdio: 'ignore' })
  const closed = once(child, 'exit')
  const page = await attach(child, profile, 120000)
  try {
    assert.equal(await page.title(), 'RETRO CODE')
    pass()
    step = 'Portable Find free'
    await page.locator('.nav[data-v=free]').click()
    await page.locator('.hero [data-do=scan]').waitFor({ timeout: 10000 })
    pass()
    // Also exercise the exact extracted executable through Playwright's Electron driver.
    const extracted = path.resolve(path.dirname(fileURLToPath(page.url())), '../../../RETRO CODE.exe')
    await check('portable-extracted', extracted)
    step = 'Portable quit'
  } finally { await page.close() }
  assert.equal((await closed)[0], 0)
  pass()
}
test().catch(e => { console.error('FAIL', step, e.message.slice(0, 550)); process.exitCode = 1 })
