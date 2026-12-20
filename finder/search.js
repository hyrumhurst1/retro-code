const { latest, record } = require('./history');
const { parseFeed } = require('./parse');

const day = 86400000;

function cachePolicy(headers, now, old = {}) {
  const control = headers.get('cache-control') ?? old.control ?? '';
  if (/\bno-store\b/i.test(control) || headers.get('vary') === '*') return {};
  const maxAge = control.match(/\bmax-age\s*=\s*"?(\d+)/i);
  const age = Math.max(Number(headers.get('age')) * 1000, now - (Date.parse(headers.get('date')) || now), 0);
  const expires = Date.parse(headers.get('expires')) || 0;
  const until = maxAge ? now + Number(maxAge[1]) * 1000 - age : expires;
  return { control, until: /\bno-cache\b/i.test(control) ? 0 : until,
    etag: headers.get('etag') ?? old.etag, modified: headers.get('last-modified') ?? old.modified };
}

async function checkFeed(feed, old, { env, now, fetchImpl, feedConfig }) {
  const check = { source: feed.id, ok: false, status: null };
  const key = feed.needs_key && env[feed.env]?.trim();
  const account = feed.account_env && env[feed.account_env];
  const skip = skipped => ({ check: { ...check, skipped }, state: old });
  if (feed.needs_key && !key) return skip('missing key');
  if (feed.account_env && !/^[a-z0-9_-]+$/i.test(account || '')) return skip('missing account');
  if (old.retryAt > now()) return skip('cooldown');
  const success = (state, cached) => ({
    check: { ...check, ok: true, cached, count: state.count }, state
  });
  if (old.cache?.until > now()) return success(old, true);

  const headers = { 'User-Agent': 'RETRO-CODE-finder' };
  if (old.cache?.etag) headers['If-None-Match'] = old.cache.etag;
  if (old.cache?.modified) headers['If-Modified-Since'] = old.cache.modified;
  if (key) {
    if (feed.auth === 'x-goog-api-key') headers['x-goog-api-key'] = key;
    else headers.Authorization = 'Bearer ' + key;
  }
  const url = account ? feed.url.replace('{' + feed.account_env + '}', account) : feed.url;
  let retryAt = 0;
  try {
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(12000), redirect: 'error' });
    check.status = res.status;
    if (res.status === 304 && (old.cache?.etag || old.cache?.modified)) {
      return success({ ...old, retryAt: 0, cache: cachePolicy(res.headers, now(), old.cache) }, true);
    }
    if (res.status !== 200) {
      const retry = res.headers.get('retry-after');
      retryAt = /^\d+$/.test(retry) ? now() + Number(retry) * 1000 : Date.parse(retry) || 0;
      await res.body?.cancel();
      throw Error('Feed unavailable');
    }
    const parsed = parseFeed(feed, await res.text(), feedConfig);
    // Never persist authenticated headers, echoed credentials or account URLs.
    if (key && JSON.stringify(parsed).includes(key)) throw Error('Unexpected credential echo');
    return success({ ...parsed, cache: key ? {} : cachePolicy(res.headers, now()) }, false);
  } catch {
    return { check, state: { ...old, retryAt: Math.max(retryAt, now() + day) } };
  }
}

function changes(source, before, after) {
  const previous = new Set(before.ids), current = new Set(after.ids);
  const priorFree = new Set(before.free), free = new Set(after.free);
  return {
    source,
    newIds: after.ids.filter(id => !previous.has(id)),
    goneIds: before.ids.filter(id => !current.has(id)),
    newFree: after.free.filter(id => !priorFree.has(id)),
    lostFree: before.free.filter(id => current.has(id) && !free.has(id)),
    newStealth: after.stealth.filter(id => !previous.has(id))
  };
}

async function search(options) {
  const { userData, feedConfig } = options;
  const previous = await latest(userData, 'offers');
  const prior = previous?.feedState || {};
  const queue = feedConfig.feeds.values();
  const results = new Map();
  // Limit simultaneous downloads. Each feed is taken from the iterator once.
  async function worker() {
    for (const feed of queue) {
      const old = prior[feed.id]?.url === feed.url ? prior[feed.id] : {};
      results.set(feed.id, await checkFeed(feed, old, options));
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  const checks = [], modelChanges = [], feedState = {}, rows = new Map();
  for (const { id, url } of feedConfig.feeds) {
    const { check, state } = results.get(id);
    checks.push(check);
    feedState[id] = { ...state, url };
    if (!check.ok) continue;
    if (state.ids && prior[id]?.ids && prior[id].url === url) {
      modelChanges.push(changes(id, prior[id], state));
    }
    for (const row of state.rows) {
      if (!rows.has(row.link) || row.verified) rows.set(row.link, row);
    }
  }
  // Re-evaluate registry leads even when only the provider feed changed.
  const leads = [...rows.values()].map(row => {
    if (!row.provider) return row;
    const provider = results.get(row.provider);
    return provider?.check.ok && provider.state.free.includes(row.model)
      ? { ...row, verified: true, status: 'zero price' } : row;
  });
  return record(userData, 'offers', { rows: leads, checks, modelChanges }, { feedState, previous });
}

module.exports = { search };
