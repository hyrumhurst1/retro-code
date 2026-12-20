// Drive the real renderer and live Finder in an isolated profile. A repeatable
// review fixture keeps the screenshots independent of model wording and speed.
const { _electron } = require('playwright-core')
const { structuredPatch } = require('diff')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawnSync } = require('node:child_process')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const pass = process.argv.find(arg => /^--pass=[1-5]$/.test(arg))?.split('=')[1]
const before = process.argv.includes('--before')
const output = path.resolve(root, '../captures/app', pass ? 'pass-' + pass : '.', before ? 'before' : pass ? 'after' : '.')
fs.mkdirSync(output, { recursive: true })
const profile = path.join(process.env.APPDATA || os.tmpdir(), 'RETRO CODE', 'capture-' + Date.now())
function sample(name, from, to) {
  const before = fs.readFileSync(path.join(root, 'demo/retro-code-demo', name), 'utf8')
  return { name, hunks: structuredPatch(name, name, before, before.replace(from, to)).hunks }
}
async function capture() {
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/key|token|secret|password/i.test(k)) delete env[k]
  const app = await _electron.launch({ args: [root, '--demo', '--user-data-dir=' + profile], env, timeout: 60000 })
  const errors = []
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(15000)
    page.on('pageerror', e => { errors.push(e.message); console.error(e.message) })
    const wait = ms => page.waitForTimeout(ms)
    const click = selector => page.locator(selector).first().click()
    const press = key => page.keyboard.press(key)
    const size = (w, h) => app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [w, h])
    await size(1440, 900)
    await page.waitForSelector('.checks')
    await page.waitForFunction(() => !scans.models?.busy && !scans.hardware?.busy && data.checkedAt, null, { timeout: 45000 })
    console.log(await page.evaluate(() => ({ models: data.rows.length, local: rows('ollama').length, feeds: data.feeds.length, failed: Object.keys(scans).filter(k => scans[k].error) })))
    await page.evaluate(() => document.fonts.ready)
    const layout = {}
    async function shot(id, mode) {
      await wait(240)
      const info = await page.evaluate(() => {
        const boxes = [...document.querySelectorAll('.side,.main,.page,.msgs,.center,.statusbar,.settings .body,.fcard,.src,.ftable td,.composer,.changes,.onboard,.dialogbody')]
        const pageBottom = document.querySelector('.page')?.getBoundingClientRect().bottom
        return { width: innerWidth, height: innerHeight, footer: document.querySelector('.statusbar').getBoundingClientRect().bottom,
          rows: [...document.querySelectorAll('.ftable tbody tr[data-id]')].filter(el => el.getBoundingClientRect().bottom <= pageBottom).length,
          tabLines: new Set([...document.querySelectorAll('.file')].map(el => el.offsetTop)).size,
          overflow: boxes.filter(el => el.scrollWidth > el.clientWidth + 2).map(el => el.className),
          privatePath: /[a-z]:\\users\\/i.test(document.body.innerText) }
      })
      assert.equal(info.footer, info.height)
      assert.equal(info.width, id.includes('1024') ? 1024 : 1440)
      assert.equal(info.height, id.includes('1024') ? 768 : 900)
      assert.equal(info.privatePath, false)
      if (/^(free|chat)/.test(id)) layout[id + '-' + mode] = { rows: info.rows, tabLines: info.tabLines }
      if (info.overflow.length) errors.push(id + ' overflow: ' + info.overflow.join())
      await page.screenshot({ path: path.join(output, id + '-' + mode + '.png') })
    }
    const fixture = [sample('index.html', '<h1>My dog</h1>', "<h1>Biscuit's page</h1>"),
      sample('styles.css', 'font-size: 3rem;', 'font: 600 3rem Georgia, serif;')]
    const renderReview = () => page.evaluate(files => {
      messages = [{ role: 'u', text: 'Make the header say "Biscuit’s page" and give it a warmer font. Then show me a preview.' },
        { role: 'step', text: 'Read index.html and styles.css' },
        { role: 'a', text: 'I changed the heading in `index.html` and gave it a softer serif in `styles.css`.\n\nYou can keep or undo each edit on the right.' },
        { role: 'step', text: 'Edited index.html and styles.css' }]
      changes = files
      show('chat')
    }, fixture)
    for (const mode of ['dark', 'light']) {
      if (mode === 'light') {
        await press('Control+Shift+l')
        await page.evaluate(() => { clearChat(); show('setup') })
      }
      await shot('setup', mode)
      await click('[data-do=next]')
      if (await page.locator('dialog[open]').count()) {
        await press('Escape')
        await page.evaluate(() => show('folder'))
      }
      await shot('folder', mode)
      await click('.drop .btn')
      await shot('perms', mode)
      await click('[data-do=next]')
      await shot('look', mode)
      await click('[data-do=next]')
      await shot('empty', mode)
      await renderReview()
      await shot('chat', mode)
      await page.evaluate(() => agentEvent('approval', { command: 'Get-Content index.html', outside: false }))
      await shot('approval', mode)
      await click('[data-do=answer][data-v=no]')
      await press('Control+k')
      await page.waitForSelector('#query', { state: 'visible' })
      await shot('palette', mode)
      await press('Escape')
      await click('.nav[data-v=free]')
      await shot('free', mode)
      await click('.cards [data-do=row]')
      await shot('connect', mode)
      await press('Escape')
      await press('Control+,')
      await shot('settings', mode)
      for (const name of ['Safety', 'Appearance', 'Find free', 'About']) {
        await click('.snav [data-v="' + name + '"]')
        await shot('settings-' + name.toLowerCase().replaceAll(' ', '-'), mode)
      }
      await click('.snav [data-v="Model and keys"]')
      await click('.settings [data-do=sources]')
      await shot('sources', mode)
      await press('Escape')
      await press('Control+m')
      await shot('picker', mode)
      await press('Escape')
      await size(1024, 768)
      for (const id of ['settings', 'chat', 'free', 'setup']) {
        await page.evaluate(id => show(id), id)
        await shot(id + '-1024', mode)
      }
      await size(1440, 900)
    }
    fs.writeFileSync(path.join(output, 'layout.json'), JSON.stringify(layout, null, 2))
    const checks = {}
    await page.evaluate(() => show('chat'))
    checks.emptySendDisabled = await page.locator('.send').isDisabled()
    await press('Control+k')
    await page.locator('#query').fill('free')
    await press('Tab')
    await press('Tab')
    checks.paletteFocusMatchesSelection = await page.evaluate(() => document.activeElement.matches('.it.on'))
    await press('Escape')
    checks.escapeRestoresFocus = await page.evaluate(() => document.activeElement.matches('.composer .in'))
    await page.locator('.file:last-child').focus()
    await press('Enter')
    checks.fileFocus = await page.evaluate(() => document.activeElement.matches('.file.on'))
    await page.evaluate(() => { currentFile = 0; show('look') })
    const motion = async value => {
      await click('[data-do=motion][data-v=' + value + ']')
      await page.waitForFunction(val => state.motion === val, value === 'on')
    }
    await motion('on')
    checks.settingFocus = await page.evaluate(() => document.activeElement.matches('[data-do=motion].on'))
    const still = () => page.evaluate(() => root.dataset.motion === 'reduced' && !document.getAnimations().length)
    checks.toggleStopsMotion = await still()
    await motion('off')
    await wait(260)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    // The media query changes before its change event is delivered.
    await page.waitForFunction(() => root.dataset.motion === 'reduced')
    await page.evaluate(() => show('setup'))
    checks.osStopsMotion = await still()
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.waitForFunction(() => root.dataset.motion === 'full')
    await wait(260)
    fs.writeFileSync(path.join(output, 'checks.json'), JSON.stringify(checks, null, 2))
    console.log(checks)
    if (pass && !before) assert.ok(Object.values(checks).every(Boolean), 'Interaction check failed')
    const frames = []
    const cdp = await page.context().newCDPSession(page)
    cdp.on('Page.screencastFrame', e => {
      frames.push({ time: e.metadata.timestamp, data: Buffer.from(e.data, 'base64') })
      cdp.send('Page.screencastFrameAck', { sessionId: e.sessionId }).catch(() => {})
    })
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 82, maxWidth: 1440, maxHeight: 900 })
    await wait(450)
    const paper = await page.locator('.onboard').elementHandle()
    await press('Control+Shift+l')
    await wait(400)
    const feedback = { themeKeptPaper: await paper.evaluate(el => el.isConnected) }
    // Drive renderer events with the review fixture. No actual commands or edits.
    await page.evaluate(() => {
      messages = messages.slice(0, 1)
      busy = true
    })
    await click('.nav[data-v=chat]')
    await wait(800)
    await page.evaluate(() => agentEvent('step', 'Read index.html and styles.css'))
    await wait(400)
    const step = await page.locator('.step').elementHandle()
    for (const text of ['The', 'The heading', 'The heading now reads', 'The heading now reads “Biscuit’s page”.']) {
      await page.evaluate(text => agentEvent('stream', text), text)
      await wait(145)
    }
    feedback.streamKeptStep = await step.evaluate(el => el.isConnected)
    await page.evaluate(() => {
      agentEvent('answer', messages.at(-1).text)
      agentEvent('approval', { command: 'Get-Content index.html', outside: false })
    })
    await wait(650)
    await click('[data-do=answer][data-v=no]')
    await page.evaluate(() => { busy = false; renderMessages(); renderChanges() })
    await wait(300)
    await page.locator('.file:last-child').click({ delay: 140 })
    await wait(500)
    await press('Control+k')
    await wait(450)
    await page.keyboard.type('free', { delay: 100 })
    await wait(300)
    await press('ArrowDown')
    await wait(350)
    await press('Enter')
    await page.waitForSelector('dialog .listrow')
    await wait(400)
    await press('Escape')
    await click('.nav[data-v=free]')
    await wait(750)
    feedback.unchangedCountersStill = await page.evaluate(() => {
      renderFinder()
      return !$$('.src .lcd').some(el => el.getAnimations().length)
    })
    fs.writeFileSync(path.join(output, 'feedback.json'), JSON.stringify(feedback, null, 2))
    console.log(feedback)
    if (pass && !before) assert.ok(Object.values(feedback).every(Boolean), 'Live feedback check failed')
    await click('.cards .btn')
    await wait(550)
    await press('Escape')
    await wait(300)
    await cdp.send('Page.stopScreencast')
    if (frames.length) {
      const stream = []
      let index = 0
      for (let t = frames[0].time; t <= frames.at(-1).time; t += 1 / 24) {
        while (frames[index + 1]?.time <= t) index++
        stream.push(frames[index].data)
      }
      const video = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', '24', '-i', '-',
        '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'fast', path.join(output, 'interactions.mp4')], { input: Buffer.concat(stream), windowsHide: true })
      assert.equal(video.status, 0, 'Interaction recording needs ffmpeg.')
    }
    assert.ok(frames.length, 'No interaction frames captured')
    console.log(await page.evaluate(() => ({ feeds: data.feeds.filter(c => c.ok).length, leads: data.leads.length, checked: data.checkedAt })))
    assert.deepEqual(errors, [])
  } finally { await app.close() }
}
capture().catch(e => { console.error(e.message.slice(0, 500)); process.exitCode = 1 })
