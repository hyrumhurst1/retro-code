const path = require('node:path');
const fs = require('node:fs/promises');
const { createPatch } = require('diff');

function tool(name, description, fields) {
  const properties = Object.fromEntries(fields.map(field => [field, { type: 'string' }]));
  return { type: 'function', name, description, deferLoading: false,
    inputSchema: { type: 'object', properties, required: fields, additionalProperties: false } };
}

const dynamicTools = [
  tool('write_file', 'Create or replace a UTF-8 file. Supply a relative path and complete content.', ['path', 'content']),
  tool('run_command', 'Run one shell command in the workspace.', ['command'])
];

// A host tool must enforce the workspace boundary even for links inside it.
async function writeFile(cwd, relative, content) {
  if (typeof content !== 'string' || typeof relative !== 'string') throw Error('Invalid file');
  const parts = relative.split(/[\\/]/);
  if (parts.some(part => !part || /[:\x00-\x1f]|[. ]$|^(\.git|\.codex|\.agents)$|^(con|aux|prn|nul|com\d|lpt\d)(\.|$)/i.test(part))) {
    throw Error('Invalid path');
  }
  let target = cwd;
  for (const part of parts.slice(0, -1)) {
    target = path.join(target, part);
    try { await fs.mkdir(target); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (!(await fs.lstat(target)).isDirectory()) throw Error('Unsafe directory');
  }
  target = path.join(target, parts.at(-1));
  const stat = await fs.lstat(target).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('Unsafe file');
  const handle = await fs.open(target, stat ? 'r+' : 'wx+');
  try {
    const opened = await handle.stat();
    if (opened.nlink !== 1 || (stat && (stat.ino !== opened.ino || stat.dev !== opened.dev)) ||
        path.relative(cwd, await fs.realpath(target)) !== path.join(...parts)) throw Error('Unsafe file');
    const before = await handle.readFile('utf8');
    const diff = createPatch(relative, before, content);
    const bytes = Buffer.from(content);
    await handle.truncate(0);
    let offset = 0;
    while (offset < bytes.length) {
      offset += (await handle.write(bytes, offset, bytes.length - offset, offset)).bytesWritten;
    }
    return { path: target, kind: stat ? { type: 'update', move_path: null } : { type: 'add' }, diff };
  } finally { await handle.close(); }
}

function reply(success, text) {
  return { success, contentItems: [{ type: 'inputText', text }] };
}

function toolHandler({ cwd, onApproval, onEvent, policy }) {
  return async (params, request) => {
    const { tool, arguments: args, threadId, turnId, callId } = params;
    if (tool === 'write_file') {
      const change = await writeFile(cwd, args.path, args.content);
      onEvent?.('item/completed', { threadId, turnId, item: {
        type: 'fileChange', id: callId, changes: [change], status: 'completed'
      } });
      return reply(true, 'File written.');
    }
    if (tool !== 'run_command' || typeof args.command !== 'string') return reply(false, 'Unknown tool.');
    const command = args.command;
    if (policy !== 'never' && await onApproval?.({ command, cwd, threadId, turnId, itemId: callId }) !== true) {
      return reply(false, 'Command declined.');
    }
    const argv = process.platform === 'win32'
      ? [path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), '-NoProfile', '-NonInteractive', '-Command', command]
      : ['/bin/sh', '-c', command];
    const result = await request('command/exec', {
      command: argv, cwd, timeoutMs: 120000,
      sandboxPolicy: { type: 'workspaceWrite', writableRoots: [], networkAccess: false,
        excludeTmpdirEnvVar: true, excludeSlashTmp: true }
    });
    return reply(result.exitCode === 0, JSON.stringify(result));
  };
}

module.exports = { dynamicTools, toolHandler, writeFile };
