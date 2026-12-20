const { createInterface } = require('node:readline');
const { spawn } = require('node:child_process');
const path = require('node:path');

function server(cwd, env) {
  const cli = path.join(path.dirname(require.resolve('@openai/codex/package.json')), 'bin/codex.js');
  return spawn(process.execPath, [cli, 'app-server', '--stdio', '--strict-config'], {
    cwd, env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
  });
}

// Request and notification names follow the generated protocol/v2 types.
function connect(child, onEvent, handleTool) {
  const pending = new Map();
  let sequence = 0;
  let stopped = false;
  function send(message) {
    if (!stopped) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }
  function request(method, params) {
    if (stopped) return Promise.reject(Error('Engine stopped'));
    const id = ++sequence;
    const { promise, resolve, reject } = Promise.withResolvers();
    pending.set(id, { resolve, reject, method });
    send({ method, params, id });
    return promise;
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    child.stdin.end();
    for (const { reject } of pending.values()) reject(Error('Engine stopped'));
    pending.clear();
    onEvent('disconnected');
  }
  async function respond({ id, method, params }) {
    if (method === 'item/tool/call') {
      let result;
      try { result = await handleTool(params, request); }
      catch { result = { success: false, contentItems: [{ type: 'inputText', text: 'Tool failed.' }] }; }
      send({ id, result });
    } else if (method === 'item/fileChange/requestApproval' || method === 'item/commandExecution/requestApproval') {
      // In-workspace patches require no extra permissions.
      send({ id, result: { decision: 'decline' } });
    } else if (method === 'item/permissions/requestApproval') {
      send({ id, result: { permissions: {}, scope: 'turn' } });
    } else {
      send({ id, error: { code: -32601, message: 'Unsupported request' } });
    }
  }
  child.once('error', stop);
  child.once('exit', stop);
  child.stdin.on('error', stop);
  const lines = createInterface({ input: child.stdout });
  lines.on('close', stop);
  lines.on('line', line => {
    let msg;
    try { msg = JSON.parse(line); } catch { return stop(); }
    if (msg.method && msg.id != null) return void respond(msg);
    if (msg.method) return onEvent(msg.method, msg.params);
    const call = pending.get(msg.id);
    if (!call) return;
    pending.delete(msg.id);
    if (msg.error) call.reject(Error(call.method + ' failed (' + msg.error.code + ')'));
    else call.resolve(msg.result);
  });
  return { request, stop, initialized: () => send({ method: 'initialized' }) };
}

module.exports = { server, connect };
