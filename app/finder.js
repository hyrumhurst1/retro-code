let filter = '', selection, visibleRows = 16
function rank(r) {
  const t = r.tags
  return 100 * !!t['harness-verified'] + 25 * !!t.tools + 10 * !!t.coding + 5 * !!t.reasoning +
    3 * !!t['long-context'] + !!t.vision + (r.model.includes('instruct') ? 6 : 0) + Math.min(1, (r.context || 0) / 1000000)
}
function rows(source) {
  return data.rows.filter(r => r.source === source).sort((a, b) => rank(b) - rank(a))
}
function best() {
  return data.rows.filter(r => ['Local', 'Zero price'].includes(r.access) && (r.tags.tools || r.tags['harness-verified']))
    .sort((a, b) => rank(b) - rank(a))[0]
}
function suggested() {
  return local.find(id => rows(id).length) || ['openrouter', 'nvidia'].find(id => rows(id).length)
}
function summary(id) {
  const c = data.checks[id]
  if (!c) return scans.models?.error ? 'Retry check' : 'Checking…'
  if (!c.ok) return local.includes(id) ? 'Server offline' : 'Unavailable' + (c.status ? ' · HTTP ' + c.status : '')
  if (c.count != null) return c.count + (id === 'openrouter' ? ' free' : id === 'nvidia' ? ' trial' : '') + (c.count === 1 ? ' model' : ' models')
  return state.keys[presets[id]?.key] ? 'Key set' : 'Key needed'
}
function renderSetup() {
  const primary = local.find(id => rows(id).length) || 'ollama'
  const chosen = suggested()
  const next = $('.steps [data-do=next]')
  const waiting = !chosen && (!scans.models || scans.models.busy)
  next.disabled = Boolean(waiting)
  next.textContent = waiting ? 'Checking…' : !chosen ? 'See sources' : (local.includes(chosen) ? 'Use ' : 'Set up ') + provider(chosen)
  $('.choices').innerHTML = [primary, 'openrouter', 'nvidia', 'more'].map(id => {
    const more = id === 'more', onPC = local.includes(id)
    const count = data.checks[id]
    const title = more ? 'More sources' : provider(id) + (onPC ? ', on this PC' : '')
    const installed = onPC && rows(id)[0]
    const sub = more ? 'All sources and your optional plan' : installed ? installed.model :
      summary(id) + (onPC ? ' · Private' : id === 'openrouter' ? ' · May log prompts' : ' · Check terms')
    const retry = !more && (count?.ok === false || (!count && scans.models?.error))
    const checking = !more && !count && !retry && !installed
    const badge = more ? 'show' : retry ? 'retry' : checking ? 'checking' : onPC ? installed ? summary(id) : 'setup' :
      state.keys[presets[id].key] ? 'key set' : 'free key'
    return button(tile(more ? 'setup' : id) + `<div><b>${esc(title)}</b><span>${esc(sub)}</span></div><div class="end">${stamp(badge, chosen === id ? 'blue' : '')}</div>`,
      more ? 'sources' : retry ? 'retry' : 'connect', id, 'choice' + (chosen === id ? ' on' : ''), checking ? 'disabled' : '')
  }).join('')
  const h = data.hardware
  const hardware = h ? [h.gpu, h.vramGB && h.vramGB + ' GB', h.ramGB + ' GB RAM'].filter(Boolean).join(' · ') : 'Checking hardware…'
  const count = data.feeds.filter(f => f.ok).length
  $('.checks').innerHTML = button(icon('hardware') + esc(scans.hardware?.error ? 'Retry hardware check' : hardware), 'scan', 'hardware', '') +
    button(icon('finder') + (scans.offers?.error ? 'Retry feed check' : scans.offers?.busy ? feedProgress.size + ' feeds returned' : count + ' feeds checked'), scans.offers?.error ? 'scan' : 'offers', 'offers', '') +
    button('All checks', 'checks', '', 'link')
}
function sourceList() {
  const order = [...local, 'openrouter', 'nvidia', ...freeSources.filter(id => ![...local, 'openrouter', 'nvidia'].includes(id))]
  openPopup('sources', 'Choose a source', order.map(id => {
    const r = sources[id]
    return button(tile(id) + `<div><b>${esc(provider(id))}</b><small>${esc(r.account)} · ${esc(r.privacy)}</small></div><span class="sp"></span>${stamp(esc(summary(id)))}`, 'connect', id, 'listrow')
  }).join('') +
    `<div class="listrow">${tile('closed')}<div><b>OpenCode Zen: free inside the OpenCode app only</b>
      <small>Refuses calls from other apps (HTTP 429 FreeUsageLimitError, checked 19 Dec).</small></div>${link('OpenCode', closed.link)}</div>` +
    button(tile('codex') + `<div><b>${provider('codex')}</b><small>Already pay for ChatGPT? Use that plan here.</small></div><span class="sp"></span>${paid()}`, 'account', 'status', 'listrow'))
}
function tags(row, limit = 9) {
  const t = Object.entries(row.tags || {}).sort(([a], [b]) => Number(b === 'harness-verified') - Number(a === 'harness-verified'))
  return `<div class="tagrow">${t.slice(0, limit).map(([name, e]) => {
    const verified = name === 'harness-verified'
    const label = name === 'long-context' && row.context ? (row.context >= 1000000 ? (row.context / 1000000).toFixed(1).replace('.0', '') + 'M' : Math.floor(row.context / 1000) + 'k') + ' context' : name.replace('long-context', 'long context')
    return `<span class="tag ${verified ? 'ok' : 'faint'}" title="${esc(e.field + (e.source ? ' · ' + e.source : ''))}">${esc(label)}</span>`
  }).join('')}${!t.some(([k]) => k === 'harness-verified') && limit > 3 ? '<span class="tag faint">harness test pending</span>' : ''}</div>`
}
function evidenceFor(row) {
  return `<details><summary>Tag evidence</summary>${Object.entries(row.tags || {}).map(([k, e]) =>
    `<p>${esc(k)} · ${esc(e.field)} ${e.source?.startsWith('https:') ? link('Source', e.source) : esc(e.source)}</p>`).join('') || 'No evidence available yet.'}</details>`
}
function options(id) { return [...rows(id), ...(data.pickers?.[id] || [])] }
function connect(id, requested, replace = false) {
  if (id === 'codex') return accountUI()
  const s = sources[id], p = presets[id]
  const choices = options(id)
  const model = requested || (state.source === id && state.model) || choices.find(r => r.model === p.defaultModel)?.model || choices[0]?.model
  selection = { id, model, replace }
  const listed = choices.length > 0 || s.check === 'models'
  const index = choices.findIndex(r => r.model === model)
  const row = choices[index >= 0 ? index : 0]
  const price = row?.access || 'Check free eligibility before use'
  const key = state.keys[p.key]
  openPopup('connect', esc(p.name), `<div class="form">
    <div class="line">${tile(id)}<h2>${esc(p.name)}</h2><span class="sp"></span>${stamp(esc(price))}</div>
    <p>${esc(s.limits)} ${esc(s.privacy)} ${link('Provider terms', s.url)}</p>
    ${p.key ? `<div>${button('Get a free key', 'link', (id === 'nvidia' ? 'https://build.nvidia.com/settings/api-keys' : s.signup))} <span class="mono">${esc(p.key)} ${esc(key)}</span></div>
      ${!key || replace ? '<input type="password" autocomplete="off" id="secret" placeholder="Paste your key" aria-label="Provider key">' : button('Replace key', 'replace', id, 'link')}
      ${id === 'cloudflare' && (replace || !state.keys.CLOUDFLARE_ACCOUNT_ID) ? '<input id="accountId" type="password" placeholder="Cloudflare account ID" aria-label="Cloudflare account ID">' : ''}` : ''}
    ${listed && !row ? `<p>${esc(summary(id))}. ${esc(s.steps[0])}</p>${link('Provider setup', s.signup)}${button('Retry', 'retry', id)}` :
      `<label>Model ${listed ? `<select id="model">${choices.map((r, i) => `<option value="${i}" ${i === index ? 'selected' : ''}>${esc(r.model)}</option>`).join('')}</select>`
        : `<input id="custom" placeholder="Model ID from your provider" value="${esc(model)}">`}</label>
       <div id="evidence"></div><div class="line">${button('Change source', 'sources')}<span class="sp"></span>${button('Use model', 'select', '', 'btn go')}</div>`}
    </div>`)
  modelEvidence()
}
function modelEvidence() {
  const row = options(selection.id)[$('#model')?.value]
  if (row) {
    selection.model = row.model
    $('#evidence').innerHTML = tags(row) + evidenceFor(row)
  }
}
function picker() {
  const top = best()
  openPopup('picker', 'Switch model', (top ? `<div class="grp">Best free coding model right now</div>${pickRow(top)}` : '') +
    `<div class="grp">Local and zero-price models</div>${data.rows.filter(r => ['Zero price', 'Local'].includes(r.access) && r !== top).map(pickRow).join('')}
    ${state.source === 'codex' ? button(provider('codex') + paid(), 'account', 'status', 'listrow') : ''}
    ${button('All sources and keys', 'sources', '', 'listrow')}`)
}
function pickRow(r) {
  return button(tile(r.source) + `<div><b>${esc(r.model)}</b>${tags(r)}</div><span class="sp"></span>${esc(r.name)}`, 'row', data.rows.indexOf(r), 'listrow')
}
function titleCase(id) {
  return id.split('/').pop().replace(/:free$|-instruct$|-\d+b-a\d+b$/i, '').split(/[-_:]/).map(word =>
    /^(?:vl|glm|\d+b|a\d+b)$/i.test(word) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}
function facts(r) {
  const s = sources[r.source]
  if (r.source === 'openrouter') return [s.limits.replace(' requests per minute.', '/min,').replaceAll(' per day', '/day').replace(' purchased', '').replace(' purchased.', ''), 'Free key', 'May log prompts']
  if (local.includes(r.source)) return ['Your hardware', 'None', 'Stays on your PC']
  return [s.limits, s.account, s.privacy.replace('Privacy terms have not been checked.', 'Check terms')]
}
function card(r, i) {
  const [limits, account, privacy] = facts(r)
  const current = state.source === r.source && state.model === r.model
  const badge = r === best() ? 'best free for code' : local.includes(r.source) ? 'private' : r.access.toLowerCase()
  const idx = data.rows.indexOf(r)
  return `<article class="paper fcard"><div class="top">${tile(r.source)}<span class="idx">0${i + 1} / ${data.rows.length}</span><span class="sp"></span>${stamp(esc(badge), i ? '' : 'blue')}</div>
    <div class="nm">${esc(titleCase(r.model))}</div><div class="via">${esc(r.name)} · ${esc(r.model)}</div>${tags(r, 3)}
    <dl><dt>limits</dt><dd>${esc(limits)}</dd><dt>account</dt><dd>${esc(account)}</dd><dt>privacy</dt><dd>${esc(privacy)}</dd></dl>
    <div class="acts">${current ? stamp(icon('ok') + 'In use', 'blue') : button('Connect', 'row', idx, i ? 'btn' : 'btn go')}${button('Details', 'details', idx)}${r.new ? stamp('new', 'blue') : ''}</div></article>`
}
function renderFinder() {
  const page = $('.page')
  if (!page) return
  const scroll = page.scrollTop
  const top = best()
  const cards = filter ? rows(filter).slice(0, 3) : [...new Set([top, rows('nvidia').find(r => r.model === presets.nvidia.defaultModel) || rows('nvidia')[0],
    rows(local.find(id => rows(id).length))[0], rows('openrouter')[0], ...data.rows].filter(Boolean))].slice(0, 3)
  const time = data.checkedAt ? new Date(data.checkedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''
  $('.hero p').innerHTML = (scans.models?.busy ? 'Checking live catalogs…' : `Checked at ${time} · ${data.added || 0} added · ${data.gone || 0} ended`) +
    ' · ' + button('View checks', 'checks', '', 'link')
  const scan = $('.hero [data-do=scan]')
  scan.disabled = Boolean(scans.models?.busy || scans.offers?.busy)
  scan.textContent = scan.disabled ? 'Checking…' : 'Sweep again'
  const counters = new Map($$('.src').map(el => [el.dataset.v, $('.lcd', el).textContent]))
  $('.sweep').innerHTML = ['openrouter', 'nvidia', ...freeSources.filter(k => !['openrouter', 'nvidia'].includes(k))].map(id => {
    const c = data.checks[id]
    const value = !c ? '...' : !c.ok ? 'off' : c.count ?? (state.keys[presets[id].key] ? 'set' : 'key')
    return button(tile(id) + esc(provider(id).replace(' Workers AI', '')) + lcd(value, counters.get(id)),
      'filter', id, 'src' + (filter === id ? ' selected' : ''), `title="${esc(summary(id))}"`)
  }).join('')
  $('.cards').innerHTML = cards.map(card).join('') || (scans.models?.busy ? '<p>Checking for available models…</p>' :
    '<p>No models available. ' + button('Review failed checks', 'checks', '', 'link') + '</p>')
  const existing = new Set($$('.ftable tr[data-id]').map(el => el.dataset.id))
  const rest = (filter ? rows(filter) : data.rows).filter(r => !cards.includes(r))
  const body = rest.slice(0, visibleRows).map(r => {
    const [limits, account, privacy] = facts(r)
    const index = data.rows.indexOf(r)
    const key = r.source + '/' + r.model
    const arriving = scans.models?.busy && !existing.has(key)
    return `<tr data-id="${esc(key)}" class="${arriving ? 'arrive' : ''}"><td class="m">${esc(r.model)} ${r.new ? stamp('new', 'blue') : ''}${tags(r, 3)}</td>
      <td>${esc(r.name)}<small>${esc(r.access)}</small></td><td>${esc(limits)}</td><td>${esc(account)}</td>
      <td>${stamp(esc(privacy), /log|check/i.test(privacy) ? 'amber' : '')}</td><td>${button('Connect', 'row', index)}</td></tr>`
  }).join('')
  $('.ftable').innerHTML = `<thead><tr><th>model</th><th>source</th><th>limits</th><th>account</th><th>privacy</th><th></th></tr></thead>
    <tbody>${body}${rest.length > visibleRows ? '<tr><td colspan="6">' + button('Show more models', 'more') + '</td></tr>' : ''}
    ${!body ? '<tr><td colspan="6">' + button('Show all sources', filter ? 'filter' : 'sources') + '</td></tr>' : ''}</tbody>`
  $('#other').innerHTML = `<div class="line">${button('More sources', 'sources')}${button('New offers', 'offers')}${button('Apply and wait', 'credits')}${button('Ended (' + data.ended.length + ')', 'ended')}</div>
    <p>Ranked by successful tool calls, listed capabilities and context. Trials and credits depend on your account.</p>`
  page.scrollTop = scroll
}
function report(kind) {
  const line = (text, action = '') => `<div class="listrow"><div>${text}</div><span class="sp"></span>${action}</div>`
  if (kind === 'checks') {
    openPopup(kind, 'Live checks', line(data.hardware ? esc(data.hardware.gpu || 'CPU') + ' · ' + data.hardware.ramGB + ' GB RAM' : 'Hardware', button('Retry', 'scan', 'hardware')) +
      Object.keys(sources).map(id => line(esc(provider(id)) + ' · ' + esc(summary(id)), button('Retry', 'scan', 'models'))).join('') +
      line('Feed sweep · ' + data.feeds.length + ' / ' + feedCount, button('Retry sweep', 'scan', 'offers')) +
      data.feeds.map(f => line(esc(f.name) + ' · ' + esc(f.ok ? 'Checked' : f.skipped || 'Unavailable'), !f.ok && !f.skipped ? button('Retry', 'scan', 'offers') : '')).join(''))
  } else if (kind === 'credits') {
    openPopup(kind, 'Apply and wait', ['students', 'startups', 'cerebras', 'together'].map(id => line(esc(sources[id].name + ' · ' + sources[id].limits), link('Details', sources[id].signup))).join(''))
  } else if (kind === 'ended') {
    openPopup(kind, 'Ended models', data.ended.map(m => line(esc(m.name + ' / ' + m.id + ' · ' + m.ended))).join('') || '<p>No ended models yet.</p>')
  } else {
    openPopup('offers', 'New offers', line(scans.offers?.busy ? 'Checking feeds…' : 'Provider-confirmed prices · Check eligibility and tool support', button('Refresh', 'scan', 'offers')) +
      data.extra.map(m => line(esc(m.name + ' / ' + m.id) + (m.new ? stamp('new', 'blue') : ''), button('Details', 'extra', data.extra.indexOf(m)))).join('') +
      data.leads.map(r => line(`<span class="muted">${esc(r.title)}</span><small>${esc(r.feed)} · ${esc(r.date?.slice(0, 10) || 'Undated')} · Unverified</small>`, link('View', r.link))).join(''))
  }
}
