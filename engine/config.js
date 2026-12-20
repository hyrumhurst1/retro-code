const path = require('node:path');
const fs = require('node:fs/promises');
const quote = JSON.stringify;

function config(provider, base, userData, policy, address) {
  const finder = path.resolve(__dirname, '../finder/server.js');
  const plan = provider.mode === 'codex-plan';
  return [
    ...(provider.model ? ['model = ' + quote(provider.model)] : []),
    'model_provider = ' + quote(provider.id),
    // Sign-in is Codex's own ChatGPT login only; tokens stay in the engine's own CODEX_HOME.
    'forced_login_method = "chatgpt"',
    'approval_policy = ' + quote(policy),
    'sandbox_mode = "workspace-write"',
    'web_search = "disabled"',
    '',
    '[features]',
    'shell_tool = false',
    'unified_exec = false',
    '',
    '[agents]',
    'enabled = false',
    '',
    '[windows]',
    'sandbox = "unelevated"',
    '',
    '[sandbox_workspace_write]',
    'network_access = false',
    'exclude_tmpdir_env_var = true',
    'exclude_slash_tmp = true',
    '',
    '[shell_environment_policy]',
    'inherit = "core"',
    'exclude = ["*KEY*", "*TOKEN*", "*SECRET*", "*PASSWORD*"]',
    '',
    ...(plan ? [] : [
      '[model_providers.' + provider.id + ']',
      'name = ' + quote(provider.name),
      'base_url = ' + quote(base),
      ...(provider.key ? ['env_key = ' + quote(provider.key)] : []),
      'wire_api = "responses"',
      ''
    ]),
    '[mcp_servers.retro-code-finder]',
    'command = ' + quote(process.execPath),
    'args = ' + quote([finder, userData, ...(address ? [address] : [])]),
    'env = { ELECTRON_RUN_AS_NODE = "1" }',
    'default_tools_approval_mode = "approve"',
    'env_vars = ["OPENROUTER_API_KEY"]',
    ''
  ].join('\n');
}

async function writeConfig(provider, base, userData, policy, address) {
  const home = path.join(userData, 'codex-home');
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(home, 'config.toml'), config(provider, base, userData, policy, address), { mode: 0o600 });
  return home;
}

module.exports = { config, writeConfig };
