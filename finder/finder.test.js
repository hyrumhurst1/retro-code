const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { createFinder, sources, how_to_connect } = require('./index');
const { presets } = require('../engine/presets');

const directory = () => fs.mkdtemp(path.join(os.tmpdir(), 'retro-finder-'));
const free = {
  id: 'text', context_length: 8000, pricing: {prompt:'0', completion:'0'},
  architecture: { output_modalities: ['text'] }, supported_parameters: ['tools']
};

function fake() {
  const state = { requests: [], models: [free], keyData: {}, offline: false };
  state.fetchImpl = async (url, opts) => {
    state.requests.push({ url, auth: !!opts.headers.Authorization });
    if (url.endsWith('/key')) return Response.json({data: state.keyData});
    if (url.endsWith('/api/tags')) return Response.json({ models: [{ name: 'installed' }] });
    if (url.includes('openrouter.ai') && url.endsWith('/models')) {
      if (state.offline) throw Error('Offline');
      return Response.json({ data: state.models });
    }
    if (url.endsWith('/models')) return Response.json({data:[{id:'model'}]});
    return new Response('Page');
  };
  return state;
}

test('All active routes have connection instructions and dated sources', () => {
  assert.equal(Object.keys(sources).length, 18);
  for (const [id, info] of Object.entries(sources)) {
    for (const field of ['privacy', 'limits', 'signup', 'url', 'verified', 'account']) assert.ok(info[field]);
    assert.equal(how_to_connect({source:info.name}).source, id);
    if (presets[id]) assert.equal(presets[id].key ?? null, info.env);
  }
  assert.throws(() => how_to_connect({source:'unknown'}));
});

test('Checks all local ports, catalogues and pages, applying all OpenRouter filters', async () => {
  const mock = fake();
  mock.models.push({ ...free, id:'image', architecture:{ output_modalities:['image'] } },
    { ...free, id:'paid', pricing:{prompt:'0',completion:'1'} },
    { ...free, id:'fee', pricing:{prompt:'0',completion:'0',request:'0.02'} },
    { ...free, id:'paidOnly', paid_only:true },
    { ...free, id:'noTools', supported_parameters:[] }, { ...free, id:'unknown', pricing:{} });
  const finder = createFinder({ userData: await directory(), fetchImpl: mock.fetchImpl, env: {} });
  const result = await finder.find_free_models({task:'text'});
  assert.equal(result.checks.length, 18);
  assert.equal(result.routes.length, 12);
  assert.equal(result.rows.length, 6);
  assert.equal(result.rows[0].model, 'text');
  assert.equal(result.rows[0].context, 8000);
  assert.equal(result.rows.find(r => r.source === 'ollama').accountNeeded, false);
  assert.ok(result.rows.every(r => r.limits && r.privacy && r.howToConnect.steps.length));
  assert.equal(result.rows.find(r => r.source === 'huggingface').access, 'Credit');
  assert.ok(!mock.requests.some(r => r.auth || r.url.endsWith('/key')));
});

test('Key stays on the key endpoint and out of saved history. Unknown quotas stay unknown', async () => {
  const userData = await directory();
  const mock = fake();
  const key = randomUUID();
  mock.keyData = { free_model_daily_requests: { remaining: 0 }, echo: key };
  const finder = createFinder({ userData, fetchImpl: mock.fetchImpl, env: {OPENROUTER_API_KEY:key} });
  assert.equal((await finder.find_free_models()).freeRequestsLeft, 0);
  assert.deepEqual(mock.requests.filter(r => r.auth).map(r => r.url), ['https://openrouter.ai/api/v1/key']);
  mock.keyData = { limit_remaining: 123, free_model_daily_requests: 50 };
  assert.equal((await finder.find_free_models()).freeRequestsLeft, null);
  const dir = path.join(userData, 'finder-history');
  for (const file of await fs.readdir(dir)) assert.ok(!(await fs.readFile(path.join(dir,file),'utf8')).includes(key));
});

test('History distinguishes added and gone models from temporary outages', async () => {
  const mock = fake();
  const finder = createFinder({ userData: await directory(), fetchImpl: mock.fetchImpl, env:{} });
  assert.deepEqual((await finder.find_free_models()).newSinceLastRun, []);
  mock.offline = true;
  assert.deepEqual((await finder.find_free_models()).goneSinceLastRun, []);
  mock.offline = false;
  mock.models = [{ ...free, id:'new' }];
  const result = await finder.find_free_models();
  assert.deepEqual(result.newSinceLastRun.map(r => r.model), ['new']);
  assert.deepEqual(result.goneSinceLastRun.map(r => r.model), ['text']);
});

test('SDK client discovers all six stdio tools and can request connection steps', async t => {
  const client = new Client({name:'retro-code-test',version:'1'});
  const transport = new StdioClientTransport({ command:process.execPath,
    args:[path.join(__dirname,'server.js'),await directory()] });
  await client.connect(transport);
  t.after(() => client.close());
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(),
    ['check_hardware','find_free_models','how_to_connect','keep_free','search_new_offers','setup_local_model']);
  const result = await client.callTool({ name:'how_to_connect', arguments:{source:'LM Studio'} });
  assert.equal(JSON.parse(result.content[0].text).source,'lmstudio');
});
