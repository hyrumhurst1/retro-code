const { _electron, chromium } = require('playwright-core')
const { setTimeout: sleep } = require('node:timers/promises')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

function cleanEnv() {
  const env = { ...process.env }
  for (const k in env) {
    if (/key|token|secret|password|^path$|^npm_|^node_|^electron_|^codex_/i.test(k)) delete env[k]
  }
  const system = path.join(process.env.SystemRoot, 'System32')
  env.PATH = [system, process.env.SystemRoot, path.join(system, 'WindowsPowerShell/v1.0'), path.join(system, 'wbem')].join(';')
  return env
}
const temp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), 'retro-' + prefix + '-'))
const launch = (executablePath, profile) => _electron.launch({
  executablePath, args: ['--user-data-dir=' + profile], env: cleanEnv(), timeout: 90000
})
// NSIS and cmd launch Electron as a grandchild without forwarding its inspector output.
async function attach(child, profile, timeout) {
  const deadline = Date.now() + timeout
  const file = path.join(profile, 'DevToolsActivePort')
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw Error('Launcher exited early with code ' + child.exitCode)
    if (fs.existsSync(file)) {
      const port = Number(fs.readFileSync(file, 'utf8').split('\n')[0])
      if (port) {
        const browser = await chromium.connectOverCDP('http://127.0.0.1:' + port)
        const context = browser.contexts()[0]
        const page = context.pages()[0] || await context.waitForEvent('page', { timeout: 30000 })
        await page.locator('.checks').waitFor({ timeout: 30000 })
        return page
      }
    }
    await sleep(200)
  }
  throw Error('Timed out waiting for the app')
}
module.exports = { cleanEnv, temp, launch, attach }
