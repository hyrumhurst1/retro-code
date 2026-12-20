const os = require('node:os');
const path = require('node:path');
const { presets } = require('../engine/presets');
const sources = require('./sources.json');
const { record } = require('./history');
const { search } = require('./search');

function defaultUserData() {
  const root = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support')
    : process.env.APPDATA || process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(root, 'RETRO CODE');
}

function how_to_connect({ source }) {
  const normalize = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const id = Object.keys(sources).find(id => [id, sources[id].name].some(s => normalize(s) === normalize(source)));
  if (!id) throw Error('Unknown source');
  const { name, steps, signup, env } = sources[id];
  return { source: id, name, signup, env, steps };
}

function modelUrl(id) {
  return id === 'ollama' ? new URL('/api/tags', presets.ollama.base).href : presets[id].base + '/models';
}

function freeTextTool(model) {
  return model.paid_only !== true && model.isFree !== false &&
    ['request', 'image', 'input_audio', 'internal_reasoning'].every(k => Number(model.pricing?.[k] ?? 0) === 0) &&
    model.pricing?.prompt === '0' && model.pricing?.completion === '0' &&
    model.architecture?.output_modalities?.includes('text') &&
    model.supported_parameters?.includes('tools');
}

function modelRows(source, models) {
  const info = sources[source];
  const rows = [];
  for (const m of models) {
    const model = source === 'ollama' ? m.name ?? m.model : m.id;
    if (typeof model !== 'string' || !model || /[\x00-\x1f\x7f]/.test(model)) continue;
    if (source === 'openrouter' && !freeTextTool(m)) continue;
    const route = source === 'openrouter' && /nemotron/i.test(model) ? 'nemotron' : source;
    const context = m.context_length ?? m.max_context_length ?? m.top_provider?.context_length ??
      m.providers?.find(p => p.status === 'live')?.context_length ?? null;
    rows.push({ source, name: info.name, model, context, limits: info.limits, account: info.account,
      accountNeeded: info.account !== 'None', privacy: info.privacy, howToConnect: how_to_connect({source: route}),
      access: source === 'huggingface' ? 'Credit' : source === 'nvidia' ? 'Trial' :
        source === 'openrouter' ? 'Zero price' : 'Local',
      possibleStealth: source === 'openrouter' && model.startsWith('openrouter/') && model !== 'openrouter/free' });
  }
  return rows;
}

// Credit balances and usage counters are not remaining request counts.
function remaining(data) {
  const daily = data?.free_model_daily_requests;
  const value = data?.free_model_daily_requests_remaining ?? daily?.remaining ?? daily?.left;
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function createFinder({ userData = defaultUserData(), fetchImpl = fetch, env = process.env,
  feedConfig = require('./feeds.json'), now = Date.now } = {}) {
  async function get(url, type = 'json', key) {
    const local = new URL(url).hostname === 'localhost';
    try {
      const res = await fetchImpl(url, {
        signal: AbortSignal.timeout(local ? 1800 : 8000),
        headers: key ? { Authorization: 'Bearer ' + key } : {},
        redirect: key || local ? 'error' : 'follow'
      });
      const result = { status: res.status, ok: res.ok };
      if (!res.ok || type === 'page') await res.body?.cancel();
      else result.data = await res.json();
      return result;
    } catch { return { status: null, ok: false }; }
  }

  async function check([source, info]) {
    const page = info.check === 'page';
    let url = page ? info.url : modelUrl(source);
    let result = await get(url, page ? 'page' : 'json');
    if (page && !result.ok && info.signup !== url) {
      url = info.signup;
      result = await get(url, 'page');
    }
    const { ok, status, data } = result;
    const check = { source, url, ok, status, method: info.check };
    if (page || !ok) return { check, rows: [] };
    const models = source === 'ollama' ? data?.models : data?.data;
    if (!Array.isArray(models)) return { check: { ...check, ok: false }, rows: [] };
    return { check, rows: modelRows(source, models) };
  }

  async function find_free_models({ task } = {}) {
    const results = await Promise.all(Object.entries(sources).map(check));
    const checks = results.map(r => r.check);
    const rows = results.flatMap(r => r.rows);
    let freeRequestsLeft = null;
    if (env.OPENROUTER_API_KEY) {
      const url = presets.openrouter.base + '/key';
      const { ok, status, data } = await get(url, 'json', env.OPENROUTER_API_KEY);
      checks.push({ source: 'openrouter-key', url, ok, status, method: 'key' });
      freeRequestsLeft = remaining(data?.data);
    }
    if (task) {
      const matches = row => row.model.toLowerCase().includes(task.trim().toLowerCase());
      rows.sort((a, b) => Number(matches(b)) - Number(matches(a)));
    }
    const routes = checks.filter(c => c.method === 'page').map(c => ({
      ...sources[c.source], source: c.source, reachable: c.ok
    }));
    return record(userData, 'models', { rows, checks, routes, freeRequestsLeft });
  }
  let pending;
  function search_new_offers() {
    pending ??= search({ userData, fetchImpl, env, feedConfig, now }).finally(() => { pending = null; });
    return pending;
  }
  return { find_free_models, how_to_connect, search_new_offers };
}

module.exports = { createFinder, defaultUserData, sources, ...createFinder() };
