const fs = require('node:fs')
const path = require('node:path')
const { createFinder, sources } = require('../finder')
const { latest } = require('../finder/history')
const { feeds } = require('../finder/feeds.json')
const { freeSources, presets } = require('../engine/presets')
const evidence = new Map(require('../finder/model-tags.json').map(r => [r.provider + '/' + r.id, r]))
const seed = require('../finder/free-sources.json')
const local = freeSources.filter(k => !presets[k].key)

function merge(list, source, models, date, kind, meta) {
  let route = list.find(r => r.id === source)
  if (!route && !models.length) return
  if (!route) {
    route = { id: source, name: meta.name, link: meta.url, new: true, date }
    list.push(route)
  }
  route.models ??= []
  const active = new Set(models)
  for (const m of route.models) {
    if (m.kind === kind && !m.ended && !active.has(m.id)) {
      m.ended = date
      m.new = false
    }
  }
  for (const id of active) {
    let entry = route.models.find(m => m.id === id && m.kind === kind)
    if (!entry) {
      entry = { id, kind }
      route.models.push(entry)
    }
    if (!entry.date || entry.ended) Object.assign(entry, { date, new: true, ended: null })
  }
}

function tagged(row, verified) {
  const key = row.source + '/' + row.model
  const e = evidence.get(key)
  const tags = { ...e?.evidence }
  if (row.source === 'openrouter') tags.tools ??= { field: 'Live catalog lists tools', source: sources.openrouter.url }
  if (verified[key]) tags['harness-verified'] = { field: 'File tool succeeded in RETRO CODE on ' + verified[key] }
  return { ...row, tags, context: row.context || e?.context_length }
}

function catalog(userData, environment, publish) {
  const file = path.join(userData, 'sources.json')
  if (!fs.existsSync(file)) fs.copyFileSync(require.resolve('../finder/free-sources.json'), file)
  const list = JSON.parse(fs.readFileSync(file))
  const save = () => fs.writeFileSync(file, JSON.stringify(list), { mode: 0o600 })
  const data = { rows: [], checks: {}, leads: [], feeds: [], extra: [], ended: [], hardware: null }
  const verified = Object.create(null)
  for (const s of list) for (const m of s.models || []) {
    if (m.verified) verified[s.id + '/' + m.id] = m.verified
  }
  const remote = Object.fromEntries(Object.entries(sources).map(([id, r]) =>
    [r.check === 'page' ? r.url : id === 'ollama' ? 'http://localhost:11434/api/tags' : presets[id].base + '/models', id]))
  // Observe the existing Finder's requests without fetching a catalog twice.
  async function progress(url, options) {
    const source = remote[url]
    const feed = options.headers?.['User-Agent'] && feeds.find(f => f.url === url)
    const report = (ok, count) => {
      if (feed) publish('feedProgress', { id: feed.id, name: feed.name, ok })
      else if (source) publish('progress', data.checks[source] = { source, ok, count })
    }
    try {
      const res = await fetch(url.replace('http://localhost:', 'http://127.0.0.1:'), options)
      if (feed || !res.ok || !source || sources[source].check === 'page') {
        report(res.ok)
        return res
      }
      const json = await res.json()
      const models = source === 'ollama' ? json.models : json.data
      const filtered = Array.isArray(models) && source === 'openrouter' ? models.filter(m =>
        !Number(m.pricing?.request ?? 0) && m.pricing?.prompt === '0' && m.pricing.completion === '0' &&
        m.architecture?.output_modalities?.includes('text') && m.supported_parameters?.includes('tools')) : models
      if (Array.isArray(filtered)) {
        const info = sources[source]
        const live = filtered.flatMap(m => {
          const model = source === 'ollama' ? m.name ?? m.model : m.id
          if (typeof model !== 'string' || !model || /[\x00-\x1f\x7f]/.test(model)) return []
          return [tagged({ source, name: info.name, model, context: m.context_length,
            access: local.includes(source) ? 'Local' : source === 'openrouter' ? 'Zero price' : source === 'nvidia' ? 'Trial' : 'Credit' }, verified)]
        })
        data.rows = data.rows.filter(r => r.source !== source).concat(live)
        publish('batch', { source, live })
      }
      report(Array.isArray(filtered), filtered?.length)
      return { ok: true, status: res.status, json: async () => source === 'openrouter' ? { data: filtered } : json }
    } catch (error) { report(false); throw error }
  }
  function decorate() {
    const entries = list.flatMap(s => (s.models || []).map(m => ({ ...m, source: s.id, name: s.name, link: s.link })))
    data.ended = entries.filter(m => m.ended)
    data.extra = entries.filter(m => !m.ended && m.kind === 'zero price' &&
      !data.rows.some(r => r.source === m.source && r.model === m.id))
    data.rows = data.rows.map(r => {
      const m = entries.find(m => !m.ended && m.source === r.source && m.id === r.model)
      return tagged({ ...r, new: Boolean(m?.new), date: m?.date }, verified)
    })
    save()
    publish('catalog', data)
  }
  function models(result) {
    data.checkedAt = result.checkedAt
    data.left = result.freeRequestsLeft
    data.added = result.newSinceLastRun.length
    data.gone = result.goneSinceLastRun.length
    data.rows = result.rows
    for (const c of result.checks) {
      const rows = data.rows.filter(r => r.source === c.source)
      data.checks[c.source] = { ...c, count: c.method === 'models' ? rows.length : undefined }
      if (c.ok && c.method === 'models' && (local.includes(c.source) || c.source === 'openrouter')) {
        merge(list, c.source, rows.map(r => r.model), result.checkedAt.slice(0, 10), local.includes(c.source) ? 'local' : 'zero price', sources[c.source])
      }
    }
    decorate()
  }
  async function offers(result) {
    const snapshot = await latest(userData, 'offers')
    data.leads = result.rows.filter(r => !r.verified)
    data.feeds = result.checks.map(c => ({ ...c, name: feeds.find(f => f.id === c.source)?.name }))
    data.pickers = {}
    for (const c of result.checks) {
      const f = feeds.find(f => f.id === c.source)
      const state = snapshot?.feedState?.[c.source]
      if (!c.ok || f?.kind !== 'models-api' || f.source !== 'provider' || !state?.ids) continue
      if (c.source !== 'openrouter') merge(list, f.id, state.free, result.checkedAt.slice(0, 10), 'zero price', f)
      if (freeSources.includes(f.id) && sources[f.id].check === 'page') {
        data.pickers[f.id] = state.ids.map(model => tagged({ source: f.id, model }, verified))
      }
    }
    decorate()
  }
  const running = new Map()
  function run(kind, fn) {
    if (running.has(kind)) return running.get(kind)
    publish('scan', { kind, busy: true })
    const job = Promise.resolve().then(fn).then(() => publish('scan', { kind, busy: false }),
      () => publish('scan', { kind, error: true })).finally(() => running.delete(kind))
    running.set(kind, job)
    return job
  }
  function scan(kind = 'all') {
    const finder = createFinder({ userData, env: environment(), fetchImpl: progress })
    const jobs = {
      models: () => finder.find_free_models({ task: 'coding' }).then(models),
      offers: () => finder.search_new_offers().then(offers),
      hardware: async () => {
        const { checkHardware } = await import('./recommender/hardware.js')
        const { gpu, ramGB, tier, vramGB } = await checkHardware()
        data.hardware = { gpu: gpu?.name, ramGB, tier, vramGB }
        publish('hardware', data.hardware)
      }
    }
    return Promise.all(Object.entries(jobs).filter(([k]) => kind === 'all' || k === kind).map(([k, fn]) => run(k, fn)))
  }
  function seen(source, model, tested = false) {
    const route = list.find(r => r.id === source)
    if (!route) return
    route.new = false
    for (const m of route.models || []) {
      if (model && model !== m.id) continue
      m.new = false
        if (tested && model) {
          m['harness-verified'] = true
          verified[source + '/' + model] = m.verified = new Date().toISOString().slice(0, 10)
        }
    }
    decorate()
  }
  return { data, scan, seen, models, offers, seed: seed.find(r => r.access === 'app-only' && r.retro_code === false && r.limits.includes('429')) }
}
module.exports = { catalog, tagged, merge, local }
