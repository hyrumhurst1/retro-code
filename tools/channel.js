const net = require('node:net')
const { once } = require('node:events')
const { randomUUID } = require('node:crypto')
const path = require('node:path')
const os = require('node:os')

// Codex starts its own stdio MCP child. Share the app's checklist state over
// a per-engine local pipe. Only model-facing calls are reachable here.
async function listen(call) {
  const name = 'retro-code-' + randomUUID()
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : path.join(os.tmpdir(), name)
  const sockets = new Set()
  const server = net.createServer(socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.setTimeout(120000, () => socket.destroy())
    let body = ''
    socket.setEncoding('utf8').on('data', async part => {
      body += part
      if (body.length > 4096) return socket.destroy()
      if (!body.endsWith('\n')) return
      socket.pause()
      try {
        const { tool, params } = JSON.parse(body)
        socket.end(JSON.stringify(await call(tool, params)), () => socket.destroy())
      } catch { socket.destroy() }
    })
  })
  server.listen(address)
  await once(server, 'listening')
  return { address, close() {
    for (const socket of sockets) socket.destroy()
    server.close()
  } }
}

async function request(address, tool, params) {
  const socket = net.connect(address)
  socket.setEncoding('utf8')
  socket.write(JSON.stringify({ tool, params }) + '\n')
  let body = ''
  for await (const chunk of socket) body += chunk
  return JSON.parse(body)
}
module.exports = { listen, request }
