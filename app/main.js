const { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { presets, freeSources, select } = require('../engine/presets')
const { openAccount } = require('../engine/account')
const { sources } = require('../finder')
const { feeds } = require('../finder/feeds.json')
const { catalog, local } = require('./catalog')
const { review, read, archive } = require('./workspace')
const { agent } = require('./agent')

app.setName('RETRO CODE')
fs.mkdirSync(app.getPath('userData'), { recursive: true })
// Match the native canonical path used by the engine, including Windows folder redirection.
const userData = fs.realpathSync.native(app.getPath('userData'))
const config = path.join(userData, 'preferences.json')
const prefs = {
  mode: 'dark', motion: false, large: false, sounds: false, demo: false, recents: [], permissions: {}, vault: {},
  ...(fs.existsSync(config) ? JSON.parse(fs.readFileSync(config)) : {})
}
const save = () => fs.writeFileSync(config, JSON.stringify(prefs), { mode: 0o600 })
let demo = process.argv.includes('--demo') || prefs.demo
let sounds = demo || prefs.sounds
const sample = path.join(userData, 'retro-code-demo')
let win, folder, activeReview, selected = demo ? {} : prefs.selected || {}
let account, login, plan = {}, usage, waiting, attachment, changing = false
const envNames = new Set([...feeds.map(f => f.env), ...freeSources.map(k => presets[k].key), 'CLOUDFLARE_ACCOUNT_ID'].filter(Boolean))
function environment() {
  const env = {}
  for (const key of envNames) {
    if (process.env[key]) env[key] = process.env[key]
    if (prefs.vault[key]) {
      try { env[key] = safeStorage.decryptString(Buffer.from(prefs.vault[key], 'base64')) } catch { /* Keychain unavailable */ }
    }
  }
  return env
}
function store(key, value) {
  if (!value) return
  if (!envNames.has(key) || !safeStorage.isEncryptionAvailable() ||
      safeStorage.getSelectedStorageBackend?.() === 'basic_text') throw Error('No keychain')
  prefs.vault[key] = safeStorage.encryptString(value).toString('base64')
  save()
}
let streaming = ''
function masked(text) {
  if (!text) return text
  for (const secret of Object.values(environment())) if (secret.length >= 4) text = text.replaceAll(secret, '[hidden]')
  if (!demo) return text
  return text.replaceAll(new RegExp(RegExp.escape(os.homedir()), 'ig'), '~')
    .replace(/(?:[a-z]:)?[\\/]+(?:users|home)[\\/]+[^\\/\s"']+/ig, '~')
}
function emit(type, data) {
  if (win?.isDestroyed() !== false) return
  if (type === 'usage') usage = data
  if (type === 'delta') {
    streaming += data
    type = 'stream'
    data = streaming
  }
  if (['answer', 'step'].includes(type)) streaming = ''
  if (typeof data === 'string') data = masked(data)
  if (type === 'changes') data = data.map(file => ({ ...file, name: masked(file.name),
    hunks: file.hunks.map(h => ({ ...h, lines: h.lines.map(masked) })) }))
  win.webContents.send('update', type, data)
}
async function approve({ command, outside }) {
  if (waiting) return false
  const pending = waiting = Promise.withResolvers()
  emit('approval', { command: masked(command), outside })
  return pending.promise
}
const finder = catalog(userData, environment, emit)
const chat = agent({ userData, catalog: finder, environment, emit, approve, getTools, redact: masked })
let checklist, generation = 0
function resetTools() {
  generation++
  checklist = null
  emit('checklist', null)
}
function getTools() {
  if (checklist) return checklist
  const created = generation
  checklist = require('../tools').createTools({
    ...require('../tools/runtime'), userData, folder, env: environment(), current: selected, catalog: finder, external,
    progress: message => emit('toolProgress', message),
    publish(card) {
      if (generation !== created) return
      emit('checklist', { ...card, say: masked(card.say) })
    },
    async select(target, verified) {
      if (created !== generation || !freeSources.includes(target.source)) throw Error('Expired choice')
      if (verified) await finder.scan('models')
      await chat.switchModel()
      const provider = select({ ...target, accountId: environment().CLOUDFLARE_ACCOUNT_ID })
      if (provider.mode === 'native') {
        await require('../engine/config').writeConfig(provider, provider.base, userData, mode() === 'read' ? 'never' : 'on-request')
      }
      chooseModel(target)
      if (verified) finder.seen(target.source, target.model, true)
      emit('state', view())
    }
  })
  return checklist
}
const label = dir => dir === sample ? 'Sample folder' : masked(dir.replace(os.homedir(), '~'))
const mode = () => prefs.permissions[folder] || 'ask'
function view() {
  const env = environment()
  const keys = {}
  for (const name of envNames) if (env[name]) keys[name] = demo || env[name].length <= 4 ? '••••' : '••••' + env[name].slice(-4)
  const recents = (demo ? [] : prefs.recents.filter(dir => dir !== sample)).concat(sample).map((dir, id) => {
    const row = { name: path.basename(dir), label: label(dir), id, sample: dir === sample }
    try { row.count = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile()).length } catch { row.missing = true }
    return row
  })
  const allowed = Object.keys(prefs.permissions).map((dir, id) => ({ id, label: label(dir), dir }))
    .filter(r => prefs.permissions[r.dir] === 'allow' && (!demo || r.dir === sample)).map(({ id, label }) => ({ id, label }))
  return { ...selected, folder: folder && path.basename(folder), mode: prefs.mode, motion: prefs.motion, large: prefs.large,
    demo, sounds, permission: mode(), allowed, keys, recents, plan, usage, version: app.getVersion() }
}
function useFolder(dir) {
  if (!dir || !path.isAbsolute(dir) || !fs.statSync(dir).isDirectory()) throw Error('Folder unavailable')
  const real = fs.realpathSync.native(dir)
  if ((demo && real !== sample) || real === path.parse(real).root || real === os.homedir() ||
      real.split(path.sep).some(p => /^\.codex$/i.test(p)) ||
      (real !== sample && [real, userData].some((r, i) => !path.relative(r, i ? real : userData).startsWith('..')))) throw Error('Choose a project folder')
  folder = real
  chat.reset()
  activeReview = review(folder)
  attachment = null
  if (!demo) {
    prefs.recents = [folder, ...prefs.recents.filter(d => d !== folder)].slice(0, 7)
    save()
  }
}
function createSample() {
  if (!fs.existsSync(sample)) fs.cpSync(path.resolve(__dirname, '../demo/retro-code-demo'), sample, { recursive: true })
}
async function external(link) {
  const url = new URL(link)
  if (url.protocol !== 'https:' || url.username || url.password) throw Error('Invalid link')
  await shell.openExternal(url.href)
}
async function refreshAccount() {
  const state = await account.status()
  plan = { signedIn: state.signedIn, name: state.plan }
  usage = plan.signedIn ? await account.usage() : null
  emit('state', view())
}
async function accountAction(action) {
  account ??= await openAccount({ userData, onEvent(type, data) {
    if (type === 'usage') emit(type, data)
  } })
  if (action === 'logout') {
    await account.signOut()
    if (selected.source === 'codex') selected = {}
    if (prefs.selected?.source === 'codex') { prefs.selected = null; save() }
  }
  if (['login', 'device'].includes(action)) {
    const result = await account.signIn({
      deviceCode: action === 'device', openUrl: external, onStarted: id => { login = id },
      showCode: ({ url, code }) => emit('device', { url, code })
    }).finally(() => { login = undefined })
    if (!result.success) throw Error('Login stopped')
  }
  await refreshAccount()
}
function chooseModel({ source, model, key, accountId }) {
  if (!Object.hasOwn(presets, source)) throw Error('Unknown source')
  if (source === 'codex' && !plan.signedIn) throw Error('Sign in first')
  if ([...local, 'openrouter', 'nvidia', 'huggingface'].includes(source) &&
      !finder.data.rows.some(r => r.source === source && r.model === model)) throw Error('Refresh this catalog')
  select({ source, model, accountId: accountId || environment().CLOUDFLARE_ACCOUNT_ID })
  if (source === 'cloudflare') store('CLOUDFLARE_ACCOUNT_ID', accountId)
  if (presets[source].key) {
    store(presets[source].key, key?.trim())
    if (!environment()[presets[source].key]) throw Error('Enter a key')
  }
  selected = { source, model }
  if (!demo) { prefs.selected = selected; save() }
  if (model) finder.seen(source, model)
  if (key) finder.scan(source === 'openrouter' ? 'models' : 'offers')
}
async function update(action, value) {
  if (chat.busy || changing) throw Error('Busy')
  changing = true
  try {
    if (activeReview?.view().length && ['folder', 'drop', 'demo', 'reset'].includes(action)) return { error: 'Keep or undo the pending edits first.' }
    await chat.close()
    resetTools()
    switch (action) {
      case 'account': await accountAction(value); break
      case 'select': chooseModel(value); break
      case 'folder': {
        if (value === 'choose' && !demo) {
          const result = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })
          if (result.canceled) return { cancelled: true }
          useFolder(result.filePaths[0])
        } else {
          const row = value === 'choose' ? { sample: true } : view().recents[value]
          useFolder(row.sample ? sample : prefs.recents[row.id])
        }
        break
      }
      case 'drop': useFolder(value); break
      case 'permission':
        if (!folder || !['ask', 'allow', 'read'].includes(value)) throw Error('Choose a folder')
        prefs.permissions[folder] = value
        save()
        break
      case 'remove': {
        if (!view().allowed.some(r => r.id === value)) throw Error('Unknown folder')
        delete prefs.permissions[Object.keys(prefs.permissions)[value]]
        save()
        break
      }
      case 'reset':
        if (!demo) throw Error('Demo only')
        await archive(sample)
        createSample()
        useFolder(sample)
        delete prefs.permissions[sample]
        selected = {}
        save()
        break
      case 'demo':
        chat.reset()
        demo = prefs.demo = Boolean(value)
        sounds = demo || prefs.sounds
        folder = activeReview = attachment = null
        selected = demo ? {} : prefs.selected || {}
        if (demo) useFolder(sample)
        save()
        break
    }
    return view()
  } finally { changing = false }
}
async function invoke(action, value) {
  switch (action) {
    case 'boot':
      return { state: view(), data: finder.data, sources, presets, freeSources, local, closed: finder.seed,
        feedCount: feeds.length, notice: fs.readFileSync(path.resolve(__dirname, '../NOTICE'), 'utf8') }
    case 'scan': finder.scan(value); return
    case 'seen': finder.seen(value.source, value.model); return
    case 'link': await external(value); return
    case 'cancel':
      if (login !== undefined) await account.cancel(login)
      return
    case 'window':
      if (value === 'close') win.close()
      if (value === 'min') win.minimize()
      if (value === 'max') win.isMaximized() ? win.unmaximize() : win.maximize()
      if (value === 'size') { win.unmaximize(); win.setContentSize(1440, 900); win.center() }
      return
    case 'license':
      if (!['LICENSE', 'NOTICE', 'third_party/codex/LICENSE', 'third_party/codex/NOTICE'].includes(value)) throw Error('Invalid licence')
      return fs.readFileSync(path.resolve(__dirname, '..', value), 'utf8')
    case 'pref': {
      const { key, val } = value
      if (key === 'mode' && ['light', 'dark', 'system'].includes(val)) prefs.mode = val
      if (['motion', 'large'].includes(key)) prefs[key] = Boolean(val)
      if (key === 'sounds') { sounds = Boolean(val); if (!demo) prefs.sounds = sounds }
      save()
      return view()
    }
    case 'attach': {
      if (!folder) throw Error('Choose a folder')
      const result = await dialog.showOpenDialog(win, { defaultPath: folder, properties: ['openFile'] })
      if (result.canceled) return
      const name = path.relative(folder, result.filePaths[0])
      await read(folder, name)
      attachment = name
      return name
    }
    case 'preview': {
      const html = await read(folder, 'index.html')
      const css = await read(folder, 'styles.css').catch(() => '')
      return { html: masked(html), css: masked(css) }
    }
    case 'answer': waiting?.resolve(value === true); waiting = null; return
    case 'stop': waiting?.resolve(false); waiting = null; resetTools(); await chat.close(); return
    case 'toolChoice': {
      if (changing || chat.busy || !checklist) throw Error('Expired option')
      const initialSelection = selected
      changing = true
      try {
        const card = await checklist.click(value)
        if (card.done && (card.connect || selected !== initialSelection)) {
          if (card.connect) await chat.switchModel()
          resetTools()
        }
      } finally { changing = false }
      return
    }
    case 'planLimit':
      if (selected.source === 'codex' && folder && (usage?.limitReached || usage?.allowed === false || usage?.primary?.usedPercent >= 100)) {
        await getTools().limit({ message: 'Usage limit', resetsAt: usage.primary?.resetsAt })
      }
      return
    case 'review':
      if (changing || chat.busy) throw Error('Busy')
      try { await activeReview.decide(value.name, value.undo) } finally { emit('changes', activeReview.view()) }
      return
    case 'turn':
      if (changing || chat.busy || typeof value.text !== 'string' || !value.text.trim()) throw Error('Busy')
      if (value.text !== '/free' && selected.source === 'codex' && !plan.signedIn) throw Error('Sign in')
      streaming = ''
      await chat.turn({ folder, ...selected, mode: mode(), review: activeReview }, value.text, value.attach && attachment)
      if (selected.source === 'openrouter') finder.scan('models')
      if (selected.source === 'codex' && account) await refreshAccount()
      return
    default: return update(action, value)
  }
}
app.whenReady().then(async () => {
  createSample()
  if (demo) useFolder(sample)
  win = new BrowserWindow({ title: 'RETRO CODE', width: 1440, height: 900, minWidth: 1024, minHeight: 660,
    frame: false, show: false, backgroundColor: '#15110D', useContentSize: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false } })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.webContents.session.setPermissionRequestHandler((_, __, respond) => respond(false))
  ipcMain.handle('retro', async (event, action, value) => {
    if (event.senderFrame !== win.webContents.mainFrame) return
    try { return await invoke(action, value) }
    catch {
      const messages = { select: 'Check the model, account details and system keychain.', review: 'The file changed on disk. Nothing was overwritten.',
        account: 'Sign-in unavailable or cancelled. Try again or use a device code.', turn: 'The turn stopped. Check your model and connection.',
        attach: 'Choose a small text file inside the project.', drop: 'Choose a project folder.', preview: 'Add an index.html file to preview.' }
      return { error: changing || chat.busy ? 'Finish the current action first.' : messages[action] || 'That action is unavailable. Try again.' }
    }
  })
  win.once('ready-to-show', () => win.show())
  await win.loadFile(path.join(__dirname, 'app.html'))
  if (selected.source === 'codex') update('account', 'status').catch(() => emit('limit'))
})
app.on('window-all-closed', () => { waiting?.resolve(false); chat.close(); account?.close(); app.quit() })
