const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startEngine } = require('../engine');

async function smoke() {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'retro-code-'));
  const userData = path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'RETRO CODE', 'smoke');
  const engine = await startEngine({
    folder, userData, source: 'ollama', model: 'qwen3-vl:8b-instruct',
    onApproval() { console.log('Declined command'); return false; },
    onEvent(method, params) {
      if (method === 'item/completed') console.log(params.item.type, params.item.status || '');
      if (method === 'error') console.log('Engine error', params.willRetry ? 'retrying' : 'failed');
    }
  });
  const timer = setTimeout(() => engine.close(), 180000);
  try {
    await engine.turn('Use the write_file tool now to add hello.txt in the working directory. Its only line must be Hello RETRO CODE. Do not use any shell commands. After applying the patch, say Done.');
    if ((await fs.readFile(path.join(folder, 'hello.txt'), 'utf8')).trim() !== 'Hello RETRO CODE') {
      throw Error('Unexpected file contents');
    }
    console.log('Verified', path.join(folder, 'hello.txt'));
  } finally {
    clearTimeout(timer);
    await engine.close();
  }
}

smoke().catch(err => { console.error(err.code || err.message); process.exitCode = 1; });
