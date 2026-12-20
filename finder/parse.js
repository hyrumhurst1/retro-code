const { parseDocument, DomUtils } = require('htmlparser2');

function date(value) {
  const ms = typeof value === 'number' ? value * 1000 : Date.parse(value);
  return Number.isFinite(new Date(ms).getTime()) && ms > 0 ? new Date(ms).toISOString() : null;
}

function lead(feed, title, link, published, verified = false) {
  return { source: feed.id, feed: feed.name, title: title.slice(0, 400), link, date: date(published),
    verified, status: verified ? 'zero price' : 'unverified' };
}

function xmlItems(feed, body) {
  const atom = feed.parse === 'atom';
  const root = parseDocument(body, { xmlMode: true }).children.find(n => n.type === 'tag');
  if (root?.name !== (atom ? 'feed' : 'rss')) throw Error('Unexpected feed root');
  const container = atom ? root : root.children.find(n => n.name === 'channel');
  const items = container.children.filter(n => n.name === (atom ? 'entry' : 'item'));
  return items.map(item => {
    const field = name => {
      const node = item.children.find(n => n.name === name);
      return node ? DomUtils.textContent(node).trim() : '';
    };
    const alternate = item.children.find(n => n.name === 'link' && (!n.attribs.rel || n.attribs.rel === 'alternate'));
    return {
      title: field('title'), url: atom ? alternate?.attribs.href : field('link') || field('guid'),
      date: field('published') || field('updated') || field('pubDate') || field('dc:date'),
      text: [field('description'), field('summary'), field('content'), field('content:encoded')].join(' ')
    };
  });
}

function jsonItems(feed, body, providers) {
  const data = JSON.parse(body);
  if (feed.parse === 'registry') {
    return Object.values(data).filter(p => providers.has(p.id)).flatMap(provider => Object.values(provider.models || {}).map(m => ({
      title: provider.name + ' / ' + m.name, text: m.id, date: m.release_date,
      provider: provider.id, model: m.id,
      url: 'https://models.dev/#' + encodeURIComponent(provider.id + '/' + m.id)
    })));
  }
  const items = feed.parse === 'array' ? data : data[feed.parse];
  return items.map(m => ({ title: m.title || m.name, url: m.url || m.link || m.html_url,
    date: m.date_published || m.published_at || m.date,
    text: m.content_text || m.content_html || m.summary || m.description || m.body || '' }));
}

const zero = value => value === 0 || (typeof value === 'string' && /^0(?:\.0+)?$/.test(value));
const zeroTiers = rates => Array.isArray(rates) && rates.length > 0 && rates.every(r => zero(r.value));

// Require a positive signal. Missing prices, a free suffix or a trial are insufficient.
function zeroPrice(feed, m) {
  if (m.paid_only || m.isFree === false || feed.id === 'synthetic') return false;
  if (feed.id === 'huggingface') return m.providers?.some(p => p.status === 'live' && p.is_free === true);
  if (feed.id === 'zenmux') {
    const p = m.pricings;
    return zeroTiers(p?.prompt) && zeroTiers(p.completion) && (!p.request || zeroTiers(p.request));
  }
  if (feed.id === 'requesty') {
    return zero(m.input_price) && zero(m.output_price) &&
      (!m.pricing?.length || m.pricing.every(r => zero(r.input_price) && zero(r.output_price)));
  }
  const p = m.pricing || m.metadata?.pricing || {};
  if (p.request !== undefined && !zero(p.request)) return false;
  if (feed.id === 'novita') return zero(p.prompt?.price_per_m) && zero(p.completion?.price_per_m);
  if (feed.id === 'vercel' && zero(p.input) &&
      (zero(p.speech_input_character_cost) || zero(p.transcription_duration_cost_per_second))) return true;
  const input = p.prompt ?? p.input ?? p.input_token ?? p.input_tokens ?? p.promptTextTokens;
  const output = p.completion ?? p.output ?? p.output_token ?? p.output_tokens ?? p.completionTextTokens;
  return zero(input) && zero(output) && [p.image, p.image_token, p.image_output].every(v => v === undefined || zero(v));
}

function catalog(feed, body, matches) {
  const data = JSON.parse(body);
  const list = feed.parse === 'array' ? data : data[feed.parse];
  if (!Array.isArray(list) || data.success === false) throw Error('Invalid catalog');
  const ids = new Set(), free = [], stealth = [], rows = [];
  for (const m of list) {
    if (feed.id === 'pollinations' && m.community) continue;
    const id = feed.id === 'cloudflare' ? m.name : m.id ?? m.model_id ?? m.model ?? m.name;
    if (typeof id !== 'string' || !id.trim() || /[\x00-\x1f\x7f]/.test(id)) throw Error('Invalid ID');
    if (ids.has(id)) continue;
    ids.add(id);
    const verified = !!zeroPrice(feed, m);
    const possibleStealth = feed.id === 'openrouter' && id.startsWith('openrouter/') &&
      !/^openrouter\/(free|auto|auto-beta|auto-code|fusion|pareto-code|bodybuilder)$/.test(id);
    if (verified) free.push(id);
    if (possibleStealth) stealth.push(id);
    if (!verified && !possibleStealth && !matches([id, m.name, m.displayName, m.title].join(' '))) continue;
    const link = feed.id === 'openrouter' ? 'https://openrouter.ai/' + id :
      (feed.account_env ? 'https://developers.cloudflare.com/workers-ai/models/' : feed.url) + '#' + encodeURIComponent(id);
    rows.push({ ...lead(feed, id, link, m.created || m.modified_at || m.added_date, verified), model: id, possibleStealth });
  }
  return { ids: [...ids], free, stealth, rows, count: ids.size };
}

function parseFeed(feed, body, { keywords, feeds }) {
  const pattern = new RegExp(keywords.map(w => RegExp.escape(w)).join('|'), 'i');
  const matches = text => pattern.test(text);
  if (feed.kind === 'models-api') return catalog(feed, body, matches);
  const providers = new Set(feeds.filter(f => f.kind === 'models-api').map(f => f.id));
  const items = feed.kind === 'json' ? jsonItems(feed, body, providers) : xmlItems(feed, body);
  const rows = [];
  let count = 0;
  for (const item of items) {
    if (typeof item.title !== 'string' || !item.title.trim() || !item.url) continue;
    const url = URL.parse(item.url, feed.url);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue;
    count++;
    const clean = value => DomUtils.textContent(parseDocument(value)).replace(/\s+/g, ' ').trim();
    const title = clean(item.title);
    if (!matches(title) && !matches(clean(String(item.text)))) continue;
    const row = lead(feed, title, url.href, item.date);
    if (item.provider) Object.assign(row, { provider: item.provider, model: item.model });
    rows.push(row);
  }
  if (!count) throw Error('No usable items');
  return { rows, count };
}

module.exports = { parseFeed };
