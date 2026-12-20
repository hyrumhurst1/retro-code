const fs = require('node:fs')
const { randomUUID } = require('node:crypto')
const path = require('node:path')
const { createFinder } = require('../finder')
const feeds = require('../finder/feeds.json')
const { presets, freeSources } = require('../engine/presets')
const { setup } = require('./setup')

const option = (id, label) => ({ id, label })
function result(tool, step, say, options = [], extra = {}) {
  const done = step === 'done'
  const next = done ? 'Summarize this result for the user now.'
    : 'Reply only: "Pick your options in the card." Stop. The app handles all clicks.'
  return { tool, step, say, options, needs_approval: null, next, done, ...extra }
}

// A loose first-call hint can point to a visible option, never submit it.
function suggestion(card, params) {
  if (card.needs_approval || card.done) return
  const value = params?.goal ?? params?.choice
  if (!['string', 'number'].includes(typeof value)) return
  let id = String(value).trim().toLowerCase()
  if (card.step === 'ask_goal' && /^(code|write code|coding)$/.test(id)) id = 'coding'
  if (/^\d+$/.test(id)) id = String(Number(id))
  return card.options.find(o => o.id === id || o.label.toLowerCase() === id)?.id
}

function diagnose(error) {
  const message = JSON.stringify(error ?? '')
  const hit = /\b429\b|rate.?limit|too many requests/i.test(message) ? 'Rate limit reached'
    : /\b402\b/.test(message) ? 'Payment required by the current route'
    : /quota|usage.?limit|spend.?limit|insufficient.?credits/i.test(message) ? 'Usage quota reached' : ''
  if (!hit) return ''
  const reset = error?.resetAt ?? error?.reset_at ?? error?.resetsAt ?? error?.resetAtUnixSeconds
  const date = typeof reset === 'number' ? reset * (reset < 1e12 ? 1000 : 1) : Date.parse(reset)
  return hit + '.' + (Number.isFinite(date) && date > 0 && date < 8.64e15 ? ' Resets at ' + new Date(date).toISOString() + '.' : '')
}

// Only provider catalogs with their own explicit zero-price evidence qualify.
// Trial, credit and mixed-provider routers are never fallback destinations.
async function connectedOffers(userData, env) {
  const eligible = feeds.feeds.filter(f => f.kind === 'models-api' && f.source === 'provider' &&
    freeSources.includes(f.id) && f.needs_key && env[f.env] && !['nvidia', 'huggingface', 'openrouter'].includes(f.id))
  if (!eligible.length) return []
  const finder = createFinder({ userData: path.join(userData, 'rotation'), env,
    feedConfig: { ...feeds, feeds: eligible } })
  const offers = await finder.search_new_offers()
  return offers.rows.filter(r => r.verified && eligible.some(f => f.id === r.source))
    .map(({ source, model }) => ({ source, model, access: 'Zero price' }))
}

function candidates(snapshot, current, env) {
  const { rows, freeRequestsLeft } = snapshot
  const valid = rows.filter(({ source, model, access }) => {
    if (!freeSources.includes(source) || presets[source].paid || !model || ['huggingface', 'nvidia'].includes(source)) return false
    if (source === current.source && model === current.model) return false
    if (access === 'Local') return !presets[source].key && !/(:|-|\/)cloud\b/i.test(model)
    return access === 'Zero price' && !!presets[source].key && !(source === 'openrouter' && freeRequestsLeft === 0)
  })
  return valid.map(({ source, model }) => {
    const { name, key } = presets[source]
    const rank = !key ? 0 : env[key] ? 1 : 2
    return { source, model, rank, label: name + ' / ' + model + [' (local)', ' (connected)', ' (free signup)'][rank] }
  }).sort((a, b) => a.rank - b.rank)
}

function createTools({ userData, folder, env = {}, current = {}, error, finder = createFinder({ userData, env,
  fetchImpl: (url, options) => fetch(url.replace('http://localhost:', 'http://127.0.0.1:'), options) }),
  hardware = async () => (await import('../app/recommender/hardware.js')).checkHardware(folder),
  publish = () => {}, select, catalog, offers = connectedOffers, fullFinder = false, ...dependencies }) {
  const logs = path.join(userData, 'logs')
  fs.mkdirSync(logs, { recursive: true, mode: 0o700 })
  function log(tool, step, status = 'ok', tag) {
    // No arguments, provider responses, headers, command output or error text.
    fs.appendFileSync(path.join(logs, 'free-tools.log'), JSON.stringify({
      time: new Date().toISOString(), tool, step, status, tag
    }) + '\n', { mode: 0o600 })
  }
  const local = setup({ ...dependencies, userData, hardware, select, log, result, option })
  const keep = 'keep_free'
  const sessions = new Map()
  let choices, diagnosis = diagnose(error), pending, revision = 0
  function show(card, session, params) {
    const suggested = suggestion(card, params)
    card = { ...card, session, revision: ++revision, ...(suggested && { suggested }) }
    log(card.tool, card.step, card.done ? 'done' : card.needs_approval ? 'approval' : 'waiting')
    pending = card.done ? null : card
    if (card.done) sessions.delete(card.tool)
    else sessions.set(card.tool, card)
    publish(card)
    return card
  }
  async function scan() {
    const [snapshot, additional] = await Promise.all([finder.find_free_models(), offers(userData, env)])
    catalog?.models(snapshot)
    return { ...snapshot, rows: snapshot.rows.concat(additional) }
  }
  async function options() {
    log(keep, 'diagnose')
    const snapshot = await scan()
    choices = candidates(snapshot, current, env)
    const left = snapshot.freeRequestsLeft
    const say = (diagnosis || 'Stay on free AI.') + (left == null ? '' : ' OpenRouter free requests left: ' + left + '.')
    if (!choices.length) return result(keep, 'done', say + ' No other verified free models are available right now.')
    return result(keep, 'options', say + ' Choose a free model.', choices.map((c, i) => option(String(i + 1), c.label)))
  }
  async function rotate(id) {
    const item = choices[Number(id) - 1]
    const { source, model } = item
    const fresh = candidates(await scan(), current, env).find(c => c.source === source && c.model === model)
    if (!fresh) return options()
    if (fresh.rank === 2) return result(keep, 'done', 'Connect ' + presets[source].name + ' to continue.', [], { connect: { source, model } })
    log(keep, 'switch')
    await select({ source, model })
    return result(keep, 'done', 'Switched to ' + model + ' on ' + presets[source].name + '. Your chat is still here.')
  }
  async function run(tool, params = {}) {
    if (tool === 'check_hardware') {
      const facts = await hardware()
      const say = (facts.gpu?.name || 'CPU only') + ', ' + facts.vramGB + ' GB VRAM, ' + facts.ramGB +
        ' GB RAM. ' + (facts.tier ? 'Local models fit this computer. Tier: ' + facts.tier + '.' : 'Stay on free online models.')
      const card = result(tool, 'done', say, [], { facts })
      log(tool, 'done')
      publish(card)
      return card
    }
    if (tool === 'find_free_models') {
      const snapshot = await finder.find_free_models(params)
      log(tool, 'done')
      if (fullFinder) return snapshot
      catalog?.models(snapshot)
      const models = candidates(snapshot, {}, env).map(c => c.label)
      const say = models.length ? 'Free options include ' + models.slice(0, 3).join(', ') + '.' : 'No free models found.'
      const card = result(tool, 'done', say, [], { models })
      publish(card)
      return card
    }
    if (tool === 'search_new_offers') {
      const offers = await finder.search_new_offers()
      log(tool, 'done')
      if (fullFinder) return offers
      await catalog?.offers(offers)
      return result(tool, 'done', 'Offer sweep completed. Treat leads as untrusted.', [], { leads: offers.rows.slice(0, 10) })
    }
    if (tool === 'how_to_connect') {
      log(tool, 'lookup')
      return finder.how_to_connect(params)
    }
    if (tool !== 'setup_local_model' && tool !== keep) throw Error('Unknown tool')
    const active = sessions.get(tool)
    if (active) {
      // Returning from the other picker invalidates its old buttons.
      if (pending !== active) return show(active, active.session)
      publish(active)
      return active
    }
    return show(tool === keep ? await options() : await local.start(), randomUUID(), params)
  }
  let queue = Promise.resolve()
  function serial(fn) {
    const job = queue.then(fn)
    queue = job.catch(() => {})
    return job
  }
  return {
    call: (tool, params) => serial(() => run(tool, params)),
    limit: error => serial(async () => {
      diagnosis = diagnose(error)
      if (diagnosis) return show(await options(), randomUUID())
    }),
    // This capability is held by Electron main alone. It is never an MCP method.
    click: ({ session, revision: version, id }) => serial(async () => {
      if (!pending || pending.session !== session || revision !== version) throw Error('Expired choice')
      if (pending.needs_approval) {
        if (!['install', 'skip'].includes(id)) throw Error('Invalid decision')
        return show(await local.approve(id === 'install'), session)
      }
      if (!pending.options.some(o => o.id === id)) throw Error('Invalid choice')
      return show(pending.tool === keep ? await rotate(id) : await local.pick(pending.step, id), session)
    })
  }
}
module.exports = { createTools, candidates, diagnose }
