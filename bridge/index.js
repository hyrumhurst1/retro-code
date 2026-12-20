const http = require('node:http');
const { once } = require('node:events');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { translate, output } = require('./translate');

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
}

async function* sseLines(body) {
  let pending = '';
  for await (const text of body.pipeThrough(new TextDecoderStream())) {
    const lines = (pending + text).split(/\r?\n/);
    pending = lines.pop();
    yield* lines;
  }
  if (pending) yield pending;
  yield '';
}

async function consumeSse(body, push) {
  let data = [], finished = false;
  for await (const line of sseLines(body)) {
    if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    if (line || !data.length) continue;
    const value = data.join('\n');
    data = [];
    if (value === '[DONE]') return;
    const chunk = JSON.parse(value);
    if (chunk.choices?.[0]?.finish_reason) finished = true;
    push(chunk);
  }
  if (!finished) throw Error('Truncated stream');
}

async function handle(req, res, base, nativeFirst) {
  if (req.url !== '/v1/responses' || req.method !== 'POST') return json(res, 404, {});
  if (req.headers.origin || !['127.0.0.1', 'localhost'].includes(req.headers.host?.split(':')[0])) {
    return json(res, 403, {});
  }
  const buffers = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32 * 1024 * 1024) return json(res, 413, {});
    buffers.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(buffers)); } catch { return json(res, 400, {}); }
  if (!body?.model || !(typeof body.input === 'string' || Array.isArray(body.input))) return json(res, 400, {});
  const controller = new AbortController();
  res.on('close', () => { if (!res.writableFinished) controller.abort(); });
  const headers = { 'Content-Type': 'application/json' };
  if (req.headers.authorization) headers.Authorization = req.headers.authorization;
  const post = (route, payload) => fetch(base + route, {
    method: 'POST', redirect: 'error', headers, body: JSON.stringify(payload),
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(300000)])
  });
  if (nativeFirst) {
    const native = await post('/responses', body);
    if (native.ok) {
      res.writeHead(native.status, { 'Content-Type': native.headers.get('content-type') || 'application/json' });
      return pipeline(Readable.fromWeb(native.body), res);
    }
    await native.body?.cancel();
    // Avoid replaying authentication, billing, quota or transient failures.
    if (![400, 404, 405, 415, 422, 501].includes(native.status)) {
      return json(res, native.status, { error: { message: 'Responses request failed' } });
    }
  }
  const { chat, names } = translate(body);
  const upstream = await post('/chat/completions', chat);
  if (!upstream.ok) {
    await upstream.body?.cancel();
    return json(res, upstream.status, { error: { message: 'Chat request failed' } });
  }
  if (body.stream) res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  const result = output(body.model, names, event => {
    if (body.stream) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
  });
  if (upstream.headers.get('content-type')?.includes('text/event-stream')) {
    await consumeSse(upstream.body, result.push);
  } else result.push(await upstream.json());
  const response = result.finish();
  if (body.stream) res.end();
  else json(res, 200, response);
}

async function startBridge(base, { nativeFirst = false } = {}) {
  const server = http.createServer((req, res) => {
    handle(req, res, base, nativeFirst).catch(() => {
      if (res.headersSent) res.end('event: error\ndata: {"type":"error","message":"Upstream stream failed"}\n\n');
      else json(res, 502, { error: { message: 'Upstream request failed' } });
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    base: 'http://127.0.0.1:' + server.address().port + '/v1',
    close() {
      return new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      });
    }
  };
}

module.exports = { startBridge };
