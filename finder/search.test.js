const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createFinder } = require('./index');
const config = require('./feeds.json');

const directory = () => fs.mkdtemp(path.join(os.tmpdir(), 'retro-sweep-'));
const select = (...ids) => ({ keywords: config.keywords, feeds: ids.map(id => config.feeds.find(f => f.id === id)) });
const free = id => ({ id, pricing: { prompt: '0', completion: '0' } });
const day = 86400000;

test('Feed definitions have unique IDs, URLs, parsing instructions and explicit key requirements', () => {
  const { feeds } = config;
  for (const field of ['id', 'url']) assert.equal(new Set(feeds.map(f => f[field])).size, feeds.length);
  for (const f of feeds) {
    assert.ok(f.name && f.signal && f.parse && ['community', 'provider'].includes(f.source));
    assert.equal(new URL(f.url).protocol, 'https:');
    assert.equal(f.needs_key, !!f.env);
    if (f.needs_key) assert.ok(f.auth && f.kind === 'models-api');
  }
});

test('RSS, Atom and JSON leads match titles and bodies, deduplicate safe links and retain dates', async () => {
  const feedConfig = select('rss-cf', 'gh-cloud', 'devpost');
  const bodies = [
    '<rss><channel><item><title>News &amp; offers</title><link>https://example.org/1</link>' +
      '<pubDate>Fri, 18 Dec 2026 01:00:00 GMT</pubDate><description><![CDATA[<b>FREE</b> tier]]></description></item>' +
      '<item><title>Trial</title><link>javascript:bad()</link></item></channel></rss>',
    '<feed><entry><title>Free</title><link href="https://example.org/1"/></entry>' +
      '<entry><title>No cost</title><updated>2026-12-18</updated><link rel="self" href="/feed"/>' +
      '<link rel="alternate" href="/article"/></entry><entry><title>News</title><link href="/ignore"/></entry></feed>',
    JSON.stringify({ hackathons: [{ title: 'Credits', url: 'https://example.org/2' }] })
  ];
  const requests = [];
  const finder = createFinder({ userData: await directory(), feedConfig, env: {}, fetchImpl: async (url, opts) => {
    requests.push(url);
    assert.equal(opts.headers['User-Agent'], 'RETRO-CODE-finder');
    assert.ok(opts.signal instanceof AbortSignal);
    assert.equal(opts.redirect, 'error');
    return new Response(bodies[requests.length - 1]);
  } });
  const [r, same] = await Promise.all([finder.search_new_offers(), finder.search_new_offers()]);
  assert.deepEqual(requests, feedConfig.feeds.map(f => f.url));
  assert.equal(r, same);
  assert.deepEqual(r.rows.map(i => i.title), ['News & offers', 'No cost', 'Credits']);
  assert.equal(r.rows[0].date, '2026-12-18T01:00:00.000Z');
  assert.equal(r.rows[1].link, 'https://github.com/article');
  assert.ok(r.rows.every(i => i.feed && !i.verified && i.status === 'unverified'));
});

test('Tracks prices, removals and possible stealth separately, across processes and failed checks', async () => {
  const userData = await directory();
  let now = Date.now(), calls = 0;
  let data = [free('gone'), free('repriced:free'), { id: 'existing' }, { id: 'openrouter/auto' }];
  const run = () => createFinder({ userData, feedConfig: select('openrouter'), now: () => now,
    fetchImpl: async () => {
      calls++;
      return data ? Response.json({ data }) : new Response('<html>Blocked</html>');
    } }).search_new_offers();
  assert.deepEqual((await run()).modelChanges, []);
  data = null;
  assert.deepEqual((await run()).goneSinceLastRun, []);
  now += day - 1;
  assert.equal((await run()).checks[0].skipped, 'cooldown');
  assert.equal(calls, 2);
  now += 2;
  data = [free('existing'), free('openrouter/test'), { id: 'openrouter/auto' },
    { id: 'repriced:free', pricing: { prompt: '0', completion: '0', request: '0.1' } }];
  const r = await run();
  assert.deepEqual(r.modelChanges, [{ source: 'openrouter', newIds: ['openrouter/test'], goneIds: ['gone'],
    newFree: ['existing', 'openrouter/test'], lostFree: ['repriced:free'], newStealth: ['openrouter/test'] }]);
  assert.deepEqual(r.goneSinceLastRun.map(i => i.model), ['gone']);
  assert.deepEqual(r.newSinceLastRun.map(i => i.model), ['existing', 'openrouter/test']);
  assert.equal(r.rows.find(i => i.model === 'repriced:free').verified, false);
  assert.deepEqual((await run()).modelChanges[0].newStealth, []);
});

test('Only provider price evidence confirms a matching registry lead', async () => {
  const feedConfig = select('huggingface', 'nvidia', 'models-dev', 'vercel');
  const bodies = [
    { data: [{ id: 'some', providers: [{ status: 'live', is_free: true }] },
      { id: 'old:free', providers: [{ status: 'offline', is_free: true }] }] },
    { data: [{ id: 'some' }] },
    Object.fromEntries(['huggingface', 'nvidia', 'outside'].map(id => [id,
      { id, name: id, models: { some: { id: 'some', name: 'Free' } } }])),
    { data: [{ id: 'no-price:free', pricing: { input: null, output: '0' } },
      { id: 'zero', pricing: { input: 0, output: '0.00' } }] }
  ];
  const finder = createFinder({ userData: await directory(), feedConfig,
    fetchImpl: async url => Response.json(bodies[feedConfig.feeds.findIndex(f => f.url === url)]) });
  const { rows } = await finder.search_new_offers();
  assert.deepEqual(rows.filter(i => i.provider).map(i => [i.provider, i.verified]),
    [['huggingface', true], ['nvidia', false]]);
  assert.deepEqual(rows.filter(i => i.verified && !i.provider).map(i => i.model), ['some', 'zero']);
});

test('Freshness, revalidation, no-store and rate limits survive restarts', async () => {
  let now = Date.now();
  const userData = await directory();
  const headers = [];
  const run = () => createFinder({ userData, feedConfig: select('nvidia'), now: () => now,
    fetchImpl: async (url, opts) => {
      headers.push(opts.headers);
      if (headers.length === 1) return Response.json({ data: [free('a')] }, { headers: {
        'cache-control': 'max-age=60', age: '10', etag: '"first"', 'last-modified': 'Fri, 18 Dec 2026 01:00:00 GMT'
      } });
      if (headers.length === 2) return new Response(null, { status: 304, headers: { 'cache-control': 'no-cache' } });
      if (headers.length === 3) return Response.json({ data: [free('a')] }, {
        headers: { 'cache-control': 'no-store, max-age=3600', etag: '"second"' } });
      return new Response(null, { status: 429, headers: { 'retry-after': '172800' } });
    } }).search_new_offers();
  const first = await run();
  now += 49000;
  assert.equal((await run()).checks[0].cached, true);
  assert.equal(headers.length, 1);
  now += 2000;
  assert.deepEqual((await run()).rows, first.rows);
  assert.equal(headers[1]['If-None-Match'], '"first"');
  assert.equal(headers[1]['If-Modified-Since'], 'Fri, 18 Dec 2026 01:00:00 GMT');
  await run();
  assert.equal((await run()).checks[0].status, 429);
  assert.deepEqual(headers[3], { 'User-Agent': 'RETRO-CODE-finder' });
  now += day;
  assert.equal((await run()).checks[0].skipped, 'cooldown');
});

test('Keyed feeds require their own credentials and keep them out of results and history', async () => {
  const userData = await directory(), env = {}, requests = [];
  const feedConfig = { ...config, feeds: config.feeds.filter(f => f.needs_key) };
  const finder = createFinder({ userData, env, feedConfig, fetchImpl: async (url, opts) => {
    requests.push({ url, ...opts });
    const feed = feedConfig.feeds.find(f => new URL(f.url).host === new URL(url).host);
    const list = [{ id: 'trial', name: 'trial' }];
    return Response.json(feed.parse === 'array' ? list : { [feed.parse]: list }, {
      headers: { etag: env[feed.env] }
    });
  } });
  await finder.search_new_offers();
  assert.equal(requests.length, 0);
  for (const f of feedConfig.feeds) env[f.env] = randomUUID();
  await finder.search_new_offers();
  assert.equal(requests.length, feedConfig.feeds.length - 1);
  env.CLOUDFLARE_ACCOUNT_ID = randomUUID();
  requests.length = 0;
  const result = await finder.search_new_offers();
  assert.equal(result.rows.length, feedConfig.feeds.length);
  for (const f of feedConfig.feeds) {
    const req = requests.find(r => r.url === f.url.replace('{CLOUDFLARE_ACCOUNT_ID}', env.CLOUDFLARE_ACCOUNT_ID));
    assert.equal(req.redirect, 'error');
    assert.ok(f.id === 'gemini' ? req.headers['x-goog-api-key'] === env[f.env] :
      req.headers.Authorization === 'Bearer ' + env[f.env]);
  }
  const dir = path.join(userData, 'finder-history');
  const files = await Promise.all((await fs.readdir(dir)).map(f => fs.readFile(path.join(dir, f), 'utf8')));
  for (const value of Object.values(env)) {
    assert.ok(!JSON.stringify(result).includes(value) && !files.some(file => file.includes(value)));
  }
});
