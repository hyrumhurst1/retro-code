const $ = (q, parent = document) => parent.querySelector(q)
const $$ = (q, parent = document) => [...parent.querySelectorAll(q)]
const root = document.documentElement
const main = $('#main'), modal = $('#modal')
const esc = v => String(v ?? '').replace(/[&<>"']/g, ch => '&#' + ch.charCodeAt(0) + ';')
const icon = id => `<i aria-hidden="true" class="icon" style="--icon:url(icons/${/^[a-z-]+$/.test(id) ? id : 'finder'}.svg)"></i>`
const tile = id => `<span class="tile">${icon(id)}</span>`
const stamp = (label, color = '') => `<span class="stamp ${color}">${label}</span>`
const button = (label, action, value = '', cls = 'btn', attrs = '') =>
  `<button class="${cls}" data-do="${action}" data-v="${esc(value)}" ${attrs}>${label}</button>`
const link = (label, url) => button(label, 'link', url, 'link')
const lcd = (text, previous) => {
  const changed = previous != null && previous !== String(text)
  return `<span class="lcd${changed ? ' tick' : ''}">${esc(text)}</span>`
}
const template = id => $('#t-' + id).innerHTML
const bar = (title, close = false) => `<div class="winbar"><span class="box"></span><span class="stripes"></span>
  <span class="ttl">${title}</span><span class="stripes"></span>${close ? button('', 'dismiss', '', 'box close', 'aria-label="Dismiss"') : '<span class="box"></span>'}</div>`
const seg = (key, items, current) => `<div class="seg">${items.map(([v, label]) => button(label, key, v, v === current ? 'on' : '', 'aria-pressed="' + (v === current) + '"')).join('')}</div>`
const toggle = (key, on) => seg(key, [['on', 'On'], ['off', 'Off']], on ? 'on' : 'off')
const paid = () => stamp(icon('paid') + 'paid plan', 'amber')
const screens = ['setup', 'folder', 'perms', 'look']
const permissionNames = { ask: 'Ask me first', allow: 'Always allow here', read: 'Read only' }
const osLight = matchMedia('(prefers-color-scheme: light)')
const osStill = matchMedia('(prefers-reduced-motion: reduce)')
let state, data, sources, presets, freeSources, local, closed, feedCount, notice
let screen, section = 'Model and keys', popup, timer, feedProgress = new Set()
const scans = {}
function toast(text) {
  clearTimeout(timer)
  if (modal.open) {
    $('.error', modal)?.remove()
    const alert = document.createElement('p')
    alert.className = 'error'
    alert.role = 'alert'
    alert.textContent = text
    $('.dialogbody').prepend(alert)
    alert.scrollIntoView()
    return
  }
  $('#toast').hidden = false
  $('#toast').textContent = text
  timer = setTimeout(() => { $('#toast').hidden = true }, 4500)
}
async function call(action, value) {
  const response = await retro.call(action, value)
  if (response?.error) throw Error(response.error)
  return response
}
function appearance() {
  root.dataset.mode = state.mode === 'system' ? (osLight.matches ? 'light' : 'dark') : state.mode
  root.dataset.motion = (state.motion || osStill.matches) ? 'reduced' : 'full'
  root.dataset.size = state.large ? 'large' : 'normal'
}
osLight.onchange = osStill.onchange = appearance
const modelName = () => state.model || (state.source === 'codex' ? 'Plan default' : 'Choose a model')
const provider = id => presets[id]?.name || sources[id]?.name || 'Select a source'
function quota() {
  if (state.source === 'codex') {
    const windows = [state.usage?.primary, state.usage?.secondary].filter(Boolean)
    return 'Your plan · ' + (windows.map(w => Math.max(0, 100 - w.usedPercent) + '% left' + (w.windowMins ? ' / ' + w.windowMins / 60 + 'h' : '')).join(' · ') || 'Usage unavailable')
  }
  if (local.includes(state.source)) return 'Local · No request cap'
  if (state.source === 'openrouter') return data.left == null ? 'Free requests left unknown' : data.left + ' free requests left'
  return state.source ? 'See provider limits' : ''
}
function chromeUI() {
  const nav = [['chat', 'Chat', 'ctrl n'], ['free', 'Find free'], ['folder', 'Open folder', 'ctrl o'], ['settings', 'Settings', 'ctrl ,']]
  const folder = esc(state.folder || 'Open folder')
  const plan = state.source === 'codex'
  const source = plan ? 'ChatGPT ' + paid() : esc(provider(state.source))
  const count = data.rows.filter(r => ['Local', 'Zero price'].includes(r.access)).length
  $('.location').innerHTML = button(icon('folder') + folder, 'go', 'folder', 'clip') + '<span>/</span>' +
    button(icon(state.source || 'setup') + source, 'sources', '', 'clip')
  const found = lcd(count || (scans.models?.busy ? '...' : 0), $('.nav .lcd')?.textContent)
  $('.side').innerHTML = nav.map(([id, label, hint]) => button(icon(id) + label + (hint ? `<span class="k">${hint}</span>` : found), 'go', id, 'nav' + ((screen === id || id === 'chat' && ['look', 'setup', 'perms'].includes(screen)) ? ' on' : ''))).join('') +
    `<h6 class="clip">${state.folder ? folder : 'Getting started'}</h6>${sessionList()}
    <div class="foot">${state.demo ? button('Demo mode', 'section', 'Appearance', 'demo') : ''}
    ${button(tile(state.source || 'setup') + `<div class="clip"><div class="m clip">${esc(modelName())}</div><div class="s">${source}</div></div>` +
      (state.source === 'openrouter' && data.left != null ? lcd(data.left) : ''), 'picker', '', 'modelchip', `title="${esc(modelName())}"`)}</div>`
  $('.statusbar').innerHTML = `${button(permissionNames[state.permission], 'section', 'Safety', '')}<b class="clip">${state.source ? source + ' / ' + esc(modelName()) : 'RETRO CODE by Hyrum Hurst'}</b>
    <span>${esc(quota())}</span><span class="sp"></span>${button('Ctrl K commands', 'palette', '', '')}<span>v${esc(state.version)}</span>`
}
function openPopup(kind, title, body, cls = '') {
  popup = kind
  modal.className = 'win ' + cls
  modal.innerHTML = bar(title, true) + `<div class="dialogbody">${body}</div>`
  if (!modal.open) modal.showModal()
  $('input', modal)?.focus()
}
function dismiss() {
  if (popup === 'account' && loggingIn) call('cancel')
  popup = null
  modal.close()
  modal.innerHTML = ''
}
function show(id) {
  if (modal.open) dismiss()
  if (id === 'chat' && (!state.source || !state.folder)) id = state.source ? 'folder' : 'setup'
  if (id === 'perms' && !state.folder) id = 'folder'
  screen = id
  if (screens.includes(id)) {
    const n = screens.indexOf(id) + 1
    main.innerHTML = `<div class="center"><section class="paper onboard"><span class="idx">step 0${n} / 04</span>
      ${id === 'look' ? '<div class="hl">Make it yours</div>' + appearanceSettings(false) : template(id)}
      <div class="steps"></div></section></div>`
    onboard()
  } else {
    const title = id === 'chat' ? esc(state.folder) + ' <em>' + esc(messages.find(m => m.role === 'u')?.text.slice(0, 45) || 'New conversation') + '</em>' : id === 'free' ? 'Find free' : 'Settings'
    main.innerHTML = `<section class="win">${bar(title)}${template(id)}</section>`
    if (id === 'chat') renderChat()
    if (id === 'free') renderFinder()
    if (id === 'settings') renderSettings()
  }
  chromeUI()
}
function onboard() {
  const n = screens.indexOf(screen)
  $('.steps').innerHTML = ['Model', 'Folder', 'Permissions', 'Look'].map((name, i) =>
    i < n ? button('0' + (i + 1) + ' ' + name, 'go', screens[i], 'st') : `<span class="st ${n === i ? 'on' : ''}">0${i + 1} ${name}</span>`).join('') +
    '<span class="sp"></span>' + (n === 0 ? theme(false) : '') + (n !== 1 ? button(n === 3 ? 'Start chat' : 'Continue', 'next', '', 'btn go') : '')
  if (n === 0) renderSetup()
  if (n === 1) {
    if (state.demo) {
      $('.drop .type').textContent = 'retro-code-demo'
      $('.drop .btn').textContent = 'Open sample folder'
      $('.drop p').textContent = 'Demo mode keeps personal folders out of the recording.'
    }
    $('.recent').innerHTML = state.recents.map(r => `<div class="r">${icon('folder')}<b class="clip">${esc(r.name)}</b>
      <span class="p clip">${esc(r.label)}</span><span class="sp"></span><span class="p">${r.missing ? 'Unavailable' : r.count + ' files'}</span>
      ${button('Open', 'folder', r.id, 'btn', r.missing ? 'disabled' : '')}</div>`).join('')
  }
  if (n === 2) {
    $('.choices').innerHTML = [
      ['ask', 'Ask me first', 'Ask before running commands or accessing anything outside this folder.'],
      ['allow', 'Always allow in this folder', 'Allow edits and local commands here. Ask if a command could reach outside the folder.'],
      ['read', 'Read only', 'Inspect and explain files. No edits or shell commands.']
    ].map(([id, title, description]) => button(icon('perms') + `<div><b>${title}</b><span>${description}</span></div><div class="end">${id === 'ask' ? stamp('default', 'blue') : ''}</div>`,
      'permission', id, 'choice' + (state.permission === id ? ' on' : ''), `aria-pressed="${state.permission === id}"`)).join('')
  }
}
