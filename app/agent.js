const path = require('node:path')
const fs = require('node:fs/promises')
const { startEngine, finderInstructions } = require('../engine')
const { server, connect } = require('../engine/rpc')
const { writeConfig } = require('../engine/config')
const { select } = require('../engine/presets')
const { read, protectedPart, inside } = require('./workspace')

// The normal engine always registers write_file. Use its lower-level app-server
// adapter for a read-only thread with a single bounded, read-only host tool.
async function reader({ userData, folder, source, model, env, onEvent, tools }) {
  const provider = select({ source, model, accountId: env.CLOUDFLARE_ACCOUNT_ID })
  let bridge, rpc, active, channel
  function close() { channel?.close(); rpc?.stop(); return bridge?.close() }
  try {
    if (['bridge', 'native-first'].includes(provider.mode)) {
      bridge = await require('../bridge').startBridge(provider.base, { nativeFirst: provider.mode === 'native-first' })
    }
    if (tools) channel = await require('../tools/channel').listen(tools.call)
    const home = await writeConfig(provider, bridge?.base ?? provider.base, userData, 'never', channel?.address)
    const childEnv = { CODEX_HOME: home }
    for (const [k, v] of Object.entries(process.env)) {
      if (/^(PATH|PATHEXT|SYSTEMROOT|WINDIR|HOME|TEMP|TMP|APPDATA|LOCALAPPDATA|USERPROFILE|PROGRAMDATA|SYSTEMDRIVE|USERNAME)$/i.test(k)) childEnv[k] = v
    }
    if (provider.key) childEnv[provider.key] = env[provider.key]
    rpc = connect(server(folder, childEnv), (method, params) => {
      onEvent(method, params)
      if (method === 'turn/completed' || method === 'disconnected') {
        if (params?.turn?.status === 'completed') active?.resolve()
        else active?.reject(Error('Turn ended'))
      }
    }, async ({ tool, arguments: args }) => {
      if (tool !== 'read_file') throw Error('Read only')
      const text = await read(folder, args.path)
      return { success: true, contentItems: [{ type: 'inputText', text: text.slice(0, 64000) }] }
    })
    await rpc.request('initialize', { clientInfo: { name: 'retro-code', version: require('../package.json').version },
      capabilities: { experimentalApi: true, requiredHumanApproval: true } })
    rpc.initialized()
    const session = await rpc.request('thread/start', {
      cwd: folder, model: provider.model, modelProvider: provider.id, sandbox: 'read-only', approvalPolicy: 'never',
      ephemeral: true, baseInstructions: 'You are RETRO CODE in read-only mode. Use read_file to inspect workspace text. Explain changes without making them. ' + finderInstructions,
      dynamicTools: [{ type: 'function', name: 'read_file', description: 'Read a relative path', deferLoading: false,
        inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } }]
    })
    if (session.sandbox.type !== 'readOnly') throw Error('Read only unavailable')
    return { close, async turn(text) {
      active = Promise.withResolvers()
      rpc.request('turn/start', { threadId: session.thread.id, input: [{ type: 'text', text, text_elements: [] }] }).catch(active.reject)
      return active.promise
    } }
  } catch (e) { await close(); throw e }
}

// Slash commands are deterministic agent actions, even without an inference key.
async function freeCommand(userData, env, catalog, emit) {
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')
  const client = new Client({ name: 'retro-code', version: require('../package.json').version })
  const transport = new StdioClientTransport({ command: process.execPath, stderr: 'ignore',
    args: [require.resolve('../finder/server'), userData], env: { ...env, ELECTRON_RUN_AS_NODE: '1' } })
  try {
    await client.connect(transport)
    for (const [name, args, accept] of [['find_free_models', { task: 'coding' }, catalog.models], ['search_new_offers', {}, catalog.offers]]) {
      emit('step', 'retro-code-finder.' + name)
      const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 240000 })
      if (result.isError) throw Error('Check failed')
      await accept(JSON.parse(result.content[0].text))
    }
  } finally { await client.close() }
}

function agent({ userData, catalog, environment, emit, approve, getTools, redact = value => value }) {
  let engine, busy = false, changes = Promise.resolve(), cancelled = false
  let history = '', resume = false, limit, toolSession
  function remember(speaker, text) {
    history = (history + speaker + ': ' + redact(text) + '\n').slice(-12000)
  }
  async function close() {
    cancelled = true
    const previous = engine
    engine = null
    await previous?.close()
  }
  async function turn({ folder, source, model, mode, review }, text, attachment) {
    if (busy) throw Error('Busy')
    busy = true
    cancelled = false
    limit = null
    const env = environment()
    const onEvent = (method, p) => {
      if (cancelled) return
      const item = p?.item
      if (method === 'item/agentMessage/delta') emit('delta', p.delta)
      if (method === 'item/completed' && item.type === 'agentMessage') {
        remember('Assistant', item.text)
        emit('answer', item.text)
      }
      if (method === 'item/completed' && item.type === 'dynamicToolCall' && item.tool === 'run_command') {
        changes = changes.then(async () => {
          if (!await review.afterCommand()) emit('step', 'Some shell changes could not be compared. Check the folder before continuing.')
          emit('changes', review.view())
        })
      }
      if (method === 'item/completed' && item.type === 'mcpToolCall') emit('step', item.tool)
      if (method === 'item/completed' && item.type === 'fileChange' && item.status === 'completed') {
        for (const change of item.changes) {
          changes = changes.then(async () => {
            await review.edit(change)
            catalog.seen(source, model, true)
            emit('changes', review.view())
            emit('step', 'Edited ' + path.relative(folder, change.path))
          }).catch(() => emit('step', 'File changed. Automatic undo is unavailable for this edit.'))
        }
      }
      if (method === 'account/rateLimits/updated' && source === 'codex') emit('usage', require('../engine/account').usageView(p))
      if (method === 'error' || method === 'turn/completed') {
        const error = p.error || p.turn?.error
        if (error && !limit && require('../tools').diagnose(error)) {
          limit = toolSession.limit(error).catch(() => emit('limit'))
        }
      }
    }
    async function onApproval({ command, cwd }) {
      if (cancelled || cwd !== folder || mode === 'read') return false
      if (/\bollama(?:\.exe)?\s+(?:pull|run|create)\b|\/api\/pull\b|ollama\.com\/download|nvidia\.com\/download/i.test(command)) {
        emit('step', 'Use Local setup to review the source, size and installation.')
        return false
      }
      const bounded = await inside(folder, command)
      if (cancelled) return false
      const yes = (mode === 'allow' && bounded) || await approve({ command, outside: !bounded })
      if (yes) { await changes; await review.beforeCommand() }
      emit('step', (yes ? 'Approved ' : 'Skipped ') + command)
      return yes && !cancelled
    }
    try {
      if (text.trim() === '/free') {
        await freeCommand(userData, env, catalog, emit)
        emit('results')
        return
      }
      if (!folder || !source) throw Error('Select a workspace')
      toolSession = getTools()
      const action = { '/hardware': 'check_hardware', '/setup': 'setup_local_model', '/keep': 'keep_free' }[text.trim()]
      if (typeof action === 'string') return await toolSession.call(action, {})
      if (!engine) {
        const start = mode === 'read' ? reader : startEngine
        const tools = { call: (name, params) => toolSession.call(name, params) }
        engine = await start({ folder, userData, source, model, env, onApproval, onEvent, tools, askBeforeCommands: true })
      }
      if (cancelled) return close()
      const files = (await fs.readdir(folder)).filter(name => !protectedPart.test(name)).slice(0, 80)
      const context = attachment ? '\nAttached file ' + attachment + ':\n' + (await read(folder, attachment)).slice(0, 64000) : ''
      const prior = resume && history ? 'Previous conversation:\n' + history + '\nCurrent request:\n' : ''
      resume = false
      remember('User', text)
      try { await engine.turn(prior + text + '\n\nWorkspace entries: ' + JSON.stringify(files) + context) }
      catch (e) { if (!limit) throw e }
    } finally {
      await limit
      await changes
      busy = false
    }
  }
  return { turn, close, get busy() { return busy },
    reset() { history = ''; resume = false },
    async switchModel() { resume = true; await close() }
  }
}
module.exports = { agent, reader, freeCommand }
