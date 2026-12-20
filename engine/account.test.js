const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { presets, select, freeSources } = require('./presets');
const { config } = require('./config');
const { usageView, ALLOWED } = require('./account');

test('Codex plan source is paid, uses the built-in provider and is never a free source', () => {
  const p = select({ source: 'codex' });
  assert.equal(p.id, 'openai');
  assert.equal(p.paid, true);
  assert.ok(!freeSources.includes('codex'));
  assert.equal(freeSources.length, Object.keys(presets).length - 1);
  const body = config(p, undefined, 'C:\\User Data', 'on-request');
  assert.ok(body.includes('model_provider = "openai"'));
  assert.ok(body.includes('forced_login_method = "chatgpt"'));
  assert.ok(!body.includes('[model_providers.'));
  assert.ok(!/^model = /m.test(body));
});

test('Usage view keeps plan limits only', () => {
  const v = usageView({ ordinaryUsageAllowed: true, rateLimitUpsell: { x: 1 }, rateLimitResetCredits: { n: 2 },
    rateLimits: { primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1 }, credits: { balance: '9' } } });
  assert.deepEqual(Object.keys(v).sort(), ['allowed', 'label', 'limitReached', 'primary', 'secondary']);
  assert.equal(v.label, 'your plan');
  assert.equal(v.primary.usedPercent, 40);
});

test('No code calls credit-spending, purchase-nudge or token-handling paths', () => {
  const banned = ['rateLimitResetCredit' + '/consume', 'sendAddCredits' + 'NudgeEmail', 'chatgpt' + 'AuthTokens', 'auth' + '.json', "type: 'api" + "Key'"];
  for (const m of ALLOWED) assert.ok(!/credit|nudge|token/i.test(m));
  const root = path.resolve(__dirname, '..');
  const files = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'protocol', '.git'].includes(e.name)) continue;
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (/\.(js|cjs|mjs|html)$/.test(e.name)) files.push(f);
    }
  })(root);
  for (const f of files) {
    const s = fs.readFileSync(f, 'utf8');
    for (const b of banned) assert.ok(!s.includes(b), b + ' found in ' + path.relative(root, f));
  }
});
