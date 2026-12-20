// Optional "Your ChatGPT plan (Codex)" source.
// Sign-in, tokens and refresh are handled entirely by the pinned Codex engine's own login flow.
// This module only starts that flow, reads the signed-in state and plan usage, and signs out.
// It never reads the engine's auth file and never calls any method that spends or buys credits.
const path = require('node:path');
const { select } = require('./presets');
const { writeConfig } = require('./config');
const { server, connect } = require('./rpc');

// The only account methods RETRO CODE may call. Anything else is refused here.
const ALLOWED = new Set([
  'initialize', 'account/read', 'account/login/start', 'account/login/cancel', 'account/logout', 'account/rateLimits/read'
]);

function safeEnv(home, env) {
  const result = { CODEX_HOME: home };
  for (const [name, value] of Object.entries(env)) {
    if (/^(path|pathext|systemroot|windir|comspec|temp|tmp|home|userprofile|appdata|localappdata|programfiles(\(x86\))?|programdata|username|lang|systemdrive)$/i.test(name)) result[name] = value;
  }
  return result;
}

function window(w) {
  return w ? { usedPercent: w.usedPercent, windowMins: w.windowDurationMins, resetsAt: w.resetsAt } : null;
}

// Plan usage only: no upsell banners, no reset credits, no credit balances.
function usageView(r) {
  const snap = r?.rateLimits ?? r;
  return {
    label: 'your plan',
    allowed: r?.ordinaryUsageAllowed ?? null,
    primary: window(snap?.primary),
    secondary: window(snap?.secondary),
    limitReached: Boolean(snap?.rateLimitReachedType)
  };
}

async function openAccount({ userData, env = process.env, onEvent } = {}) {
  if (!path.isAbsolute(userData || '')) throw Error('Absolute userData required');
  const home = await writeConfig(select({ source: 'codex' }), undefined, userData, 'on-request');
  const waiters = new Map();
  const rpc = connect(server(userData, safeEnv(home, env)), (method, params) => {
    if (method === 'account/login/completed') {
      const w = waiters.get(params?.loginId) ?? waiters.get(null);
      w?.(params);
    }
    if (method === 'account/rateLimits/updated') onEvent?.('usage', usageView(params));
    if (method === 'account/updated') onEvent?.('account', null);
    if (method === 'disconnected') for (const w of waiters.values()) w({ success: false, error: 'Engine stopped' });
  }, async () => ({ success: false, contentItems: [] }));
  const call = (method, params) => {
    if (!ALLOWED.has(method)) throw Error('Not allowed: ' + method);
    return rpc.request(method, params);
  };
  await call('initialize', {
    clientInfo: { name: 'retro-code', title: 'RETRO CODE', version: require('../package.json').version },
    capabilities: { experimentalApi: true }
  });
  rpc.initialized();

  async function status() {
    const { account } = await call('account/read', {});
    if (account?.type !== 'chatgpt') return { signedIn: false };
    // Email is never passed to the UI.
    return { signedIn: true, plan: account.planType, workspace: account.workspaceName ?? null };
  }

  // openUrl opens the engine's sign-in page in the user's normal browser (shell.openExternal in the app).
  // showCode is used for the device-code fallback.
  async function signIn({ deviceCode = false, openUrl, showCode, onStarted } = {}) {
    const res = await call('account/login/start', deviceCode ? { type: 'chatgptDeviceCode' } : { type: 'chatgpt' });
    const done = new Promise(resolve => waiters.set(res.loginId ?? null, resolve));
    onStarted?.(res.loginId); // lets the UI offer Cancel via cancel(loginId)
    if (res.type === 'chatgpt') await openUrl(res.authUrl);
    else if (res.type === 'chatgptDeviceCode') await showCode({ url: res.verificationUrl, code: res.userCode });
    else throw Error('Unexpected login type');
    const result = await done;
    waiters.delete(res.loginId ?? null);
    return { loginId: res.loginId, success: Boolean(result.success), error: result.success ? null : (result.error || 'Sign-in failed') };
  }

  const cancel = loginId => call('account/login/cancel', { loginId });
  const signOut = () => call('account/logout', undefined);
  // Null when not signed in or the plan reports nothing.
  const usage = async () => {
    try { return usageView(await call('account/rateLimits/read', undefined)); }
    catch { return null; }
  };
  const close = () => rpc.stop();
  return { status, signIn, cancel, signOut, usage, close };
}

module.exports = { openAccount, usageView, ALLOWED };
