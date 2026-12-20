const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { presets, select, freeSources } = require('./presets');
const { config } = require('./config');
const { writeFile, toolHandler } = require('./tools');

test('All presets use Responses with isolated IDs, correct auth and Finder', () => {
  assert.equal(Object.keys(presets).length, 13);
  for (const source of freeSources) {
    const p = select({ source, model: 'some/model', accountId: 'account' });
    const body = config(p, p.base, 'C:\\User Data', 'on-request');
    assert.ok(body.includes('[model_providers.rc-' + source + ']'));
    assert.ok(body.includes('wire_api = "responses"'));
    assert.ok(body.includes('[mcp_servers.retro-code-finder]'));
    assert.ok(body.includes('sandbox_mode = "workspace-write"'));
    assert.ok(body.includes('sandbox = "unelevated"'));
    assert.ok(body.includes('shell_tool = false'));
    if (p.key) assert.ok(body.includes('env_key = "' + p.key + '"'));
    else assert.ok(!body.includes('env_key'));
    if (source === 'cloudflare') assert.ok(body.includes('/accounts/account/ai/'));
  }
  assert.equal(select({source:'nvidia'}).model, 'nvidia/nemotron-3.5-lightning-30b-a3b');
  assert.throws(() => select({source:'cloudflare', accountId:'../', model:'m'}));
  assert.throws(() => select({source:'ollama', model:'x\n'}));
  assert.throws(() => select({source:'constructor', model:'x'}));
});

test('File edits include a diff and reject traversal, metadata and linked files', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'retro-files-'));
  const file = 'folder/example.txt';
  assert.equal((await writeFile(cwd, file, 'Before')).kind.type, 'add');
  assert.match((await writeFile(cwd, file, 'After')).diff, /-Before[\s\S]*\+After/);
  await fs.link(path.join(cwd, file), path.join(cwd, 'alias'));
  await fs.symlink(os.tmpdir(), path.join(cwd, 'outside'), 'junction');
  for (const name of ['../escape', '/bad', 'bad:stream', '.git/config', '.codex/a', 'alias', 'outside/link']) {
    await assert.rejects(writeFile(cwd, name, 'No'));
  }
  assert.equal(await fs.readFile(path.join(cwd, file), 'utf8'), 'After');
});

test('Every command requires explicit approval unless disabled and stays sandboxed', async () => {
  const call = { tool: 'run_command', arguments: { command: 'echo Good' } };
  let executions = 0;
  async function request(method, params) {
    assert.equal(method, 'command/exec');
    assert.equal(params.sandboxPolicy.type, 'workspaceWrite');
    assert.equal(params.sandboxPolicy.networkAccess, false);
    executions++;
    return { exitCode: 0 };
  }
  for (const options of [{}, {onApproval: () => false}, {onApproval: () => 'yes'}]) {
    assert.equal((await toolHandler(options)(call, request)).success, false);
  }
  assert.equal(executions, 0);
  await toolHandler({ onApproval: async () => true })(call, request);
  await toolHandler({ policy: 'never' })(call, request);
  assert.equal(executions, 2);
});
