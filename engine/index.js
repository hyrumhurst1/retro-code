const path = require('node:path');
const { realpath } = require('node:fs/promises');
const { dynamicTools, toolHandler } = require('./tools');
const { select } = require('./presets');
const { writeConfig } = require('./config');
const { server, connect } = require('./rpc');

const finderInstructions = 'Open app cards directly. For local model setup or installation, your first and only tool must be setup_local_model. ' +
  'Never run check_hardware or find_free_models before setup_local_model. All checks are built in. ' +
  'For quota recovery use only keep_free. Once a card opens, reply in one line and leave every choice to the user.';

function environment(home, key, env) {
  const result = { CODEX_HOME: home };
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(path|pathext|systemroot|windir|comspec|temp|tmp|home|userprofile|appdata|localappdata|programfiles(\(x86\))?|programdata|username|lang|shell|systemdrive|psmodulepath)$/i.test(name)) {
      result[name] = value;
    }
  }
  for (const name of [key, 'OPENROUTER_API_KEY']) {
    if (name && env[name]) result[name] = env[name];
  }
  return result;
}

async function startEngine(options) {
  const { userData, folder, onEvent, onApproval, env = process.env } = options;
  if (!path.isAbsolute(userData) || !path.isAbsolute(folder)) throw Error('Absolute paths required');
  const cwd = await realpath(folder);
  const provider = select({ ...options, accountId: options.accountId ?? env.CLOUDFLARE_ACCOUNT_ID });
  if (provider.key && !env[provider.key]) throw Error('Set ' + provider.key);
  const policy = options.askBeforeCommands === false ? 'never' : 'on-request';
  let bridge, rpc, active, threadId, channel;
  function event(method, params) {
    if (method === 'disconnected' || (method === 'turn/completed' && params.threadId === threadId)) {
      const turn = active;
      active = null;
      if (params?.turn?.status === 'completed') turn?.resolve(params.turn);
      else turn?.reject(Error('Turn ' + (params?.turn?.status ?? 'disconnected')));
    }
    onEvent?.(method, params);
  }
  async function close() {
    channel?.close();
    rpc?.stop();
    await bridge?.close();
  }
  async function turn(text) {
    if (active) throw Error('A turn is already running');
    const completion = active = Promise.withResolvers();
    rpc.request('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] })
      .catch(err => {
        if (active === completion) active = null;
        completion.reject(err);
      });
    return completion.promise;
  }
  try {
    if (provider.mode === 'bridge' || provider.mode === 'native-first') {
      bridge = await require('../bridge').startBridge(provider.base, { nativeFirst: provider.mode === 'native-first' });
    }
    if (options.tools) channel = await require('../tools/channel').listen(options.tools.call);
    const home = await writeConfig(provider, bridge?.base ?? provider.base, userData, policy, channel?.address);
    rpc = connect(server(cwd, environment(home, provider.key, env)), event, toolHandler({ cwd, onApproval, onEvent, policy }));
    await rpc.request('initialize', {
      clientInfo: { name: 'retro-code', title: 'RETRO CODE', version: require('../package.json').version },
      capabilities: { experimentalApi: true, requiredHumanApproval: true, requestAttestation: false }
    });
    rpc.initialized();
    const session = await rpc.request('thread/start', {
      cwd, model: provider.model, modelProvider: provider.id, approvalPolicy: policy,
      sandbox: 'workspace-write', ephemeral: true,
      dynamicTools,
      baseInstructions: 'You are RETRO CODE, a coding assistant. Use write_file for edits and run_command for shell commands. ' +
        finderInstructions + ' Complete the task, then reply concisely.'
    });
    if (session.sandbox.type !== 'workspaceWrite' || session.approvalPolicy !== policy) {
      throw Error('Engine did not confirm workspace and approval policy');
    }
    threadId = session.thread.id;
    return { turn, close, threadId };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = { startEngine, finderInstructions };
