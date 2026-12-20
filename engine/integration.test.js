const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { startEngine } = require('./index');
const { presets } = require('./presets');

test('Pinned app-server uses Finder, bridged tools, approvals, file changes and streaming', {timeout:60000}, async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'retro-integration-'));
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'retro-data-'));
  const calls = [
    ['mcp__retro_code_finder__how_to_connect', {source:'ollama'}],
    ['run_command', {command:'echo Decline'}],
    ['run_command', {command:'echo Approved'}],
    ['write_file', {path:'test.txt', content:'Written'}]
  ];
  const requests = [];
  const upstream = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const i = requests.push(JSON.parse(raw)) - 1;
    const call = calls[i];
    const delta = call ? { tool_calls:[{ id:'call_' + i, index:0, type:'function',
      function:{name:call[0],arguments:JSON.stringify(call[1])} }] } : { content:'Complete' };
    res.writeHead(200, {'Content-Type':'text/event-stream'});
    res.end('data: ' + JSON.stringify({choices:[{delta,finish_reason:call ? 'tool_calls' : 'stop'}]}) + '\n\ndata: [DONE]\n\n');
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const old = presets.llamacpp.base;
  presets.llamacpp.base = 'http://127.0.0.1:' + upstream.address().port + '/v1';
  t.after(() => { presets.llamacpp.base = old; upstream.close(); });
  const events = [], approvals = [];
  const engine = await startEngine({ folder, userData, source:'llamacpp', model:'test-model', env:{},
    onApproval({ command }) { approvals.push(command); return command === 'echo Approved'; },
    onEvent(method,params) { events.push({method,params}); }
  });
  t.after(() => engine.close());
  await engine.turn('Test the tools');
  const names = requests[0].tools.map(t => t.function.name);
  assert.ok(calls.every(([name]) => names.includes(name)));
  assert.ok(!names.some(name => ['exec_command','shell','shell_command','write_stdin'].includes(name)));
  assert.deepEqual(approvals,['echo Decline','echo Approved']);
  const outputs = requests.at(-1).messages.filter(m => m.role === 'tool').map(m => m.content);
  assert.match(outputs[0], /ollama.com/);
  assert.match(outputs[1], /declined/i);
  assert.match(outputs[2], /Approved/);
  assert.equal(await fs.readFile(path.join(folder,'test.txt'),'utf8'), 'Written');
  assert.ok(events.some(e => e.params?.item?.type === 'fileChange'));
  assert.ok(events.some(e => e.method === 'item/agentMessage/delta'));
});
