const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { startBridge } = require('./index');

async function fixture(t, handler, options) {
  const auth = 'Bearer ' + randomUUID();
  const requests = [];
  const upstream = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push({ path: req.url, authorized: req.headers.authorization === auth, ...JSON.parse(raw) });
    handler(res, requests.length, auth);
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const bridge = await startBridge('http://127.0.0.1:' + upstream.address().port + '/v1', options);
  t.after(async () => { await bridge.close(); upstream.close(); });
  function post(body) {
    return fetch(bridge.base + '/responses', {
      method: 'POST', headers: { authorization: auth },
      body: JSON.stringify({ model: 'local', input: 'Hello', ...body })
    });
  }
  return { requests, post };
}

const tools = [{ type: 'function', name: 'find', parameters: { type: 'object' } }];
const tool = (index, args, name) => ({ index, id: name && 'c' + index, function: { name, arguments: args } });

test('Non-streaming instructions, images, function history, calls and usage', async t => {
  const { requests, post } = await fixture(t, res => res.end(JSON.stringify({
    choices: [{ message: { content: 'Here', tool_calls: [tool(0, '{}', 'find')] } }],
    usage: { prompt_tokens: 2, completion_tokens: 3 }
  })));
  const result = await (await post({ tools, instructions: 'Help', tool_choice: { type: 'function', name: 'find' },
    input: [
      { role: 'user', content: [{ type: 'input_text', text: 'Look' }, { type: 'input_image', image_url: 'local' }] },
      { type: 'function_call', call_id: 'a', name: 'find', arguments: '{}' },
      { type: 'function_call_output', call_id: 'a', output: 'Found' }
    ] })).json();
  const [req] = requests;
  assert.equal(req.path, '/v1/chat/completions');
  assert.ok(req.authorized);
  assert.equal(req.tools[0].function.name, 'find');
  assert.equal(req.tool_choice.function.name, 'find');
  assert.equal(req.messages[0].content, 'Help');
  assert.equal(req.messages[1].content[1].image_url.url, 'local');
  assert.equal(req.messages[2].tool_calls[0].id, 'a');
  assert.deepEqual(req.messages[3], { role: 'tool', tool_call_id: 'a', content: 'Found' });
  assert.equal(result.output[0].content[0].text, 'Here');
  assert.equal(result.output[1].call_id, 'c0');
  assert.equal(result.usage.total_tokens, 5);
});

test('Fragmented SSE with UTF-8 and interleaved parallel tool calls', async t => {
  const { post } = await fixture(t, res => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(': ping\r\n\r\n');
    for (const delta of [{ content: 'Café' }, { tool_calls: [tool(0, '{', 'find'), tool(1, '{', 'find')] },
      { tool_calls: [tool(1, '"n":1}'), tool(0, '}')] }]) {
      const frame = Buffer.from('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\r\n\r\n');
      for (const byte of frame) res.write(Buffer.of(byte));
    }
    res.end('data: [DONE]\n\n');
  });
  const res = await post({ stream: true, tools });
  assert.match(res.headers.get('content-type'), /event-stream/);
  const events = (await res.text()).split('\n').filter(s => s.startsWith('data:')).map(s => JSON.parse(s.slice(5)));
  assert.ok(events.every((e, i) => e.sequence_number === i));
  assert.equal(events[0].type, 'response.created');
  assert.equal(events.find(e => e.type === 'response.output_text.delta').delta, 'Café');
  assert.equal(events.filter(e => e.type === 'response.function_call_arguments.delta').length, 4);
  assert.equal(events.at(-1).type, 'response.completed');
  assert.deepEqual(events.at(-1).response.output.slice(1).map(c => c.arguments), ['{}', '{"n":1}']);
});

test('Native-first forwards successful Responses and falls back on unsupported endpoints', async t => {
  const { post, requests } = await fixture(t, (res, n) => {
    if (n === 1) return res.end('{"native":true}');
    if (n === 2) return res.writeHead(404).end();
    res.end('{"choices":[{"message":{"content":"OK"}}]}');
  }, { nativeFirst: true });
  assert.equal((await (await post()).json()).native, true);
  assert.equal((await (await post()).json()).status, 'completed');
  assert.deepEqual(requests.map(r => r.path), ['/v1/responses', '/v1/responses', '/v1/chat/completions']);
});

test('Upstream auth errors never echo secrets or retry', async t => {
  const { post, requests } = await fixture(t, (res, n, auth) => res.writeHead(401).end(auth), {nativeFirst:true});
  const result = await post();
  assert.equal(result.status, 401);
  assert.equal((await result.json()).error.message, 'Responses request failed');
  assert.equal(requests.length, 1);
});
