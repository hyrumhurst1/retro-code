const displayText = text => state.demo ? text.replace(/(?:[a-z]:)?[\\/]+(?:users|home)[\\/]+[^\\/\s"']+/ig, '~') : text
let messages = [], changes = [], currentFile = 0, attachment, busy = false, approval, draft = '', previewPending = false
let checklist, toolBusy = false, progressText = ''
function checklistView(card) {
  const gate = card.needs_approval
  const heading = gate ? 'Approval needed' : card.tool === 'keep_free' ? 'Keep free' : 'Local setup'
  const disabled = busy || toolBusy ? 'disabled' : ''
  const pick = (id, label, cls = 'btn') => button(esc(label), 'toolChoice', id, cls, disabled)
  return `<section class="paper checklist"><span class="idx">${heading}</span>
    <b>${esc(card.say)}</b>
    ${card.tool === 'keep_free' ? '<small>Online models receive recent chat text with your next message.</small>' : ''}
    ${gate ? `<code>${esc(gate.command)}</code>${gate.url === gate.command ? '' : '<small>' + esc(gate.url) + '</small>'}
      <strong>${esc(gate.size)}</strong><div class="line">${pick('skip', 'Skip')}${pick('install', gate.kind === 'model' ? 'Install' : 'Open official page', 'btn go')}</div>`
      : `<div class="picks">${card.options.map(o => pick(o.id, o.label)).join('')}</div>`}
    <span role="status">${esc(progressText)}</span></section>`
}
function sessionList() {
  if (!messages.length) {
    const target = !state.source ? 'setup' : !state.folder ? 'folder' : 'chat'
    return button({ setup: 'Pick a model', folder: 'Choose a folder', chat: 'New conversation' }[target], 'go', target, 'sess')
  }
  return button(esc(messages[0].text) + '<small>Current conversation</small>', 'go', 'chat', 'sess on')
}
function clearChat() {
  messages = []
  changes = []
  currentFile = 0
  draft = ''
  previewPending = false
  attachment = approval = null
  checklist = null
}
function renderChat() {
  $('.composer .in').value = draft
  $('.composer .mono').textContent = modelName() + (state.source === 'codex' ? ' · paid plan' : '')
  $('.composer .attach').textContent = attachment ? '× ' + attachment : '@ file'
  renderMessages(true)
  renderChanges()
  $('.composer .in').focus()
}
const messageText = text => esc(text).replace(/`([^`\n]+)`/g, '<code>$1</code>')
function renderMessages(force = false) {
  const list = $('.msgs')
  if (!list) return
  const bottom = list.scrollHeight - list.clientHeight - list.scrollTop < 60
  list.innerHTML = messages.map(m => m.role === 'step' ? `<div class="step">${icon(m.text.startsWith('Edited') ? 'write-file' : 'run-command')}${esc(m.text)}</div>` :
    `<div class="${m.role}">${messageText(m.text)}${m.stream ? '<span class="caret"></span>' : ''}</div>`).join('') ||
    `<div class="welcome"><h2>What should we build?</h2><p>${state.permission === 'read' ? 'Ask about a file in this folder.' : 'Describe a change or attach a file to get started.'}</p>
    ${state.demo ? button('Make this a website about my dog', 'dog') : ''}</div>`
  if (!busy && previewPending) list.innerHTML += '<div class="paper approve"><div class="q"><span class="idx">Preview ready</span><b>Open index.html in a sandbox?</b></div>' + button('Skip', 'skipPreview') + button('Open preview', 'preview', '', 'btn go') + '</div>'
  if (checklist) list.innerHTML += checklistView(checklist)
  if (approval) list.innerHTML += `<div class="paper approve"><div class="q"><span class="idx">Approval needed</span>
    <b>${approval.outside ? 'This may access files outside the folder' : 'Run this command?'}</b><code>${esc(approval.command)}</code></div>
    ${button('Skip', 'answer', 'no')}${button('Run once', 'answer', 'yes', 'btn go')}</div>`
  else if (busy && !messages.at(-1)?.stream) list.innerHTML += `<div class="thinking">${icon('working')} Waiting for ${esc(provider(state.source))}…</div>`
  else if (!busy && !checklist) list.innerHTML += `<div class="line">${button(icon('free') + 'Let it find the rest', 'agentFree', '', 'link')}
    ${button('Local setup', 'toolStart', '/setup', 'link')}${button('Hardware', 'toolStart', '/hardware', 'link')}${button('Keep free', 'toolStart', '/keep', 'link')}
    ${button('Preview page', 'preview', '', 'link')}</div>`
  updateSend()
  if (bottom || force || approval) list.scrollTop = list.scrollHeight
}
function updateSend() {
  const send = $('.send')
  const label = busy ? 'Stop' : 'Send'
  if (!send.firstChild || send.ariaLabel !== label) {
    send.innerHTML = icon(busy ? 'error' : 'send')
    send.ariaLabel = send.title = label
  }
  send.disabled = toolBusy || (!busy && !draft.trim())
}
function renderChanges() {
  const pane = $('.changes')
  if (!pane) return
  const count = changes.length
  const totals = file => {
    const types = file.hunks.flatMap(h => h.lines.map(l => l[0]))
    return `<span class="n"><span class="p">+${types.filter(x => x === '+').length}</span> <span class="m">-${types.filter(x => x === '-').length}</span></span>`
  }
  const pair = all => ['Undo', 'Keep'].map(a => button(a + (all ? ' all' : ''), 'review', a + (all ? 'All' : ''), 'btn', busy ? 'disabled' : '')).join('')
  pane.innerHTML = `<div class="head"><b>Changes</b><span class="muted mono">${count} file${count === 1 ? '' : 's'}</span><span class="sp"></span>${count ? pair(true) : ''}</div>`
  if (!count) {
    pane.innerHTML += `<div class="empty">${icon('write-file')}<b>No pending edits</b><p>File changes will appear here for review.</p></div>`
    return
  }
  if (!changes[currentFile]) currentFile = 0
  const file = changes[currentFile]
  pane.innerHTML += `<div class="files">${changes.map((f, i) => button(icon('write-file') + '<span class="clip">' + esc(f.name) + '</span>' + totals(f),
    'file', i, 'file' + (i === currentFile ? ' on' : ''))).join('')}</div>
    <div class="paper diff"><div class="dh"><span>${esc(file.name)}</span><span class="sp stripes"></span><span class="idx">${currentFile + 1} / ${count}</span></div><div class="codebox"><table>
    ${file.hunks.map(h => {
      let a = h.oldStart, b = h.newStart
      return `<tr class="hunk"><td></td><td class="code">@@ -${a},${h.oldLines} +${b},${h.newLines} @@</td></tr>` +
        h.lines.map(l => {
          if (l.startsWith('\\')) return '<tr class="hunk"><td></td><td class="code">' + esc(l.slice(1)) + '</td></tr>'
          const cls = l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : 'ctx'
          const line = cls === 'del' ? a : b
          if (cls !== 'add') a++
          if (cls !== 'del') b++
          return `<tr class="${cls}"><td class="ln">${line}</td><td class="code">${esc(l.slice(1))}</td></tr>`
        }).join('')
    }).join('')}</table></div><div class="acts">${pair(false)}</div></div>`
}
async function send(text) {
  if (busy || toolBusy || !text.trim()) return
  text = text.trim()
  if (text === '/') return palette()
  busy = true
  messages.push({ role: 'u', text: displayText(text) })
  if (screen === 'chat') $('.main .ttl em').textContent = messages[0].text.slice(0, 45)
  draft = ''
  const attach = Boolean(attachment)
  attachment = null
  if (screen === 'chat') renderChat()
  chromeUI()
  try {
    await call('turn', { text, attach })
    if (text !== '/free' && state.demo && changes.length) previewPending = true
  } catch (error) { messages.push({ role: 'a', text: error.message }) }
  finally {
    busy = false
    approval = null
    if (messages.at(-1)) messages.at(-1).stream = false
    renderMessages()
    renderChanges()
  }
}
function agentEvent(type, value) {
  if (type === 'toolProgress') {
    progressText = value
    const status = $('.checklist [role=status]')
    if (status) status.textContent = value
    return
  }
  if (type === 'checklist') {
    progressText = ''
    if (value?.done) {
      messages.push({ role: 'a', text: value.say })
      if (value.tool === 'setup_local_model' || value.tool === 'keep_free') checklist = null
      if (value.connect) connect(value.connect.source, value.connect.model)
    } else checklist = value
    if (value && screen !== 'chat' && state.folder) show('chat')
    renderMessages(true)
    return
  }
  if (type === 'approval') { approval = value; if (screen !== 'chat') show('chat') }
  if (type === 'changes') { changes = value; renderChanges(); ripple('.changes') }
  if (type === 'step') { messages.push({ role: 'step', text: value }); ripple('.composer') }
  if (type === 'stream' || type === 'answer') {
    if (!messages.at(-1)?.stream) messages.push({ role: 'a', text: '' })
    const m = messages.at(-1)
    m.text = value
    m.stream = type === 'stream'
    // Only the open reply changes while tokens arrive. Keep earlier tool rows still.
    const list = $('.msgs')
    const tail = list?.lastElementChild
    if (m.stream && !approval && (tail?.matches('.thinking') || tail?.querySelector('.caret'))) {
      const follow = list.scrollHeight - list.clientHeight - list.scrollTop < 60
      tail.className = 'a'
      tail.innerHTML = messageText(value) + '<span class="caret"></span>'
      if (follow) list.scrollTop = list.scrollHeight
      return
    }
    const previous = messages.at(-2)
    if (!m.stream && previous?.role === 'a' && previous.text.replace(/[.\s]+$/, '') === value.replace(/[.\s]+$/, '')) messages.splice(-2, 1)
  }
  if (type === 'results') {
    messages.push({ role: 'step', text: 'Finder finished. Open Find free to review the results.' })
    filter = ''
    show('free')
  }
  if (type === 'limit') {
    messages.push({ role: 'a', text: 'Usage limit reached. Open Find free for local or zero-price models.' })
    toast('Usage limit reached. Choose a free source.')
    show('free')
  }
  renderMessages()
  if (type === 'step') $$('.msgs .step').at(-1)?.classList.add('arrive')
}
async function preview() {
  const { html, css } = await call('preview')
  openPopup('preview', 'Local preview', '<iframe title="Preview" sandbox></iframe>')
  $('iframe', modal).srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><style>${css}</style>${html}`
}
