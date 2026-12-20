const { randomUUID } = require('node:crypto');
const id = prefix => prefix + '_' + randomUUID().replaceAll('-', '');

function content(value) {
  if (!Array.isArray(value)) return typeof value === 'string' ? value : JSON.stringify(value);
  const parts = value.map(p => {
    if (p.type === 'input_image') return { type: 'image_url', image_url: { url: p.image_url, detail: p.detail } };
    return { type: 'text', text: p.text ?? p.refusal ?? '' };
  });
  return parts.every(p => p.type === 'text') ? parts.map(p => p.text).join('') : parts;
}

function translate(body) {
  const messages = [];
  const names = new Map();
  const tools = [];
  function addTool(t, namespace) {
    if (t.type === 'namespace') return t.tools.forEach(child => addTool(child, t.name));
    if (t.type !== 'function') return;
    const name = namespace ? namespace + '__' + t.name : t.name;
    names.set(name, { name: t.name, namespace });
    tools.push({ type: 'function', function: { name, description: t.description,
      parameters: t.parameters ?? { type: 'object', properties: {} }, strict: t.strict } });
  }
  for (const t of body.tools || []) addTool(t);
  if (body.instructions) messages.push({ role: 'system', content: body.instructions });
  const items = typeof body.input === 'string' ? [{ role: 'user', content: body.input }] : body.input;
  for (const item of items) {
    if (item.type === 'function_call') {
      if (!messages.at(-1)?.tool_calls) messages.push({ role: 'assistant', content: null, tool_calls: [] });
      const name = item.namespace ? item.namespace + '__' + item.name : item.name;
      messages.at(-1).tool_calls.push({ id: item.call_id, type: 'function',
        function: { name, arguments: item.arguments } });
    } else if (item.type === 'function_call_output') {
      messages.push({ role: 'tool', tool_call_id: item.call_id, content: content(item.output) });
    } else if (item.role) {
      messages.push({ role: item.role === 'developer' ? 'system' : item.role, content: content(item.content) });
    }
  }
  const chat = { model: body.model, messages, stream: !!body.stream,
    temperature: body.temperature, top_p: body.top_p, max_tokens: body.max_output_tokens };
  if (tools.length) {
    chat.tools = tools;
    chat.tool_choice = body.tool_choice?.type === 'function'
      ? { type: 'function', function: { name: body.tool_choice.name } } : body.tool_choice;
    chat.parallel_tool_calls = body.parallel_tool_calls;
  }
  return { chat, names };
}

// Reassemble text and parallel calls by their Chat Completions index. The
// Responses output index is separate and includes assistant messages.
function output(model, names, emit) {
  const response = { id: id('resp'), object: 'response', created_at: Math.floor(Date.now() / 1000),
    status: 'in_progress', model, output: [], error: null, usage: null };
  const calls = new Map();
  let message, reason, sequence = 0;
  function event(type, data) { emit({ type: 'response.' + type, sequence_number: sequence++, ...data }); }
  function add(item) {
    const output_index = response.output.push(item) - 1;
    event('output_item.added', { output_index, item });
    return { item_id: item.id, output_index };
  }
  event('created', { response });
  event('in_progress', { response });
  function push(chunk) {
    if (chunk.error) throw Error('Upstream error');
    const usage = chunk.usage;
    if (usage) response.usage = {
      input_tokens: usage.prompt_tokens ?? 0, output_tokens: usage.completion_tokens ?? 0,
      total_tokens: usage.total_tokens ?? (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0),
      input_tokens_details: { cached_tokens: usage.prompt_tokens_details?.cached_tokens ?? 0 },
      output_tokens_details: { reasoning_tokens: usage.completion_tokens_details?.reasoning_tokens ?? 0 }
    };
    const choice = chunk.choices?.[0];
    if (!choice) return;
    reason = choice.finish_reason ?? reason;
    const delta = choice.delta ?? choice.message;
    if (delta?.content) {
      if (!message) {
        const item = { type: 'message', role: 'assistant', status: 'in_progress', id: id('msg'), content: [] };
        message = { ...add(item), content_index: 0 };
        const part = { type: 'output_text', text: '', annotations: [] };
        item.content.push(part);
        event('content_part.added', { ...message, part });
      }
      response.output[message.output_index].content[0].text += delta.content;
      event('output_text.delta', { ...message, delta: delta.content });
    }
    for (const [i, tool] of (delta?.tool_calls ?? []).entries()) {
      const index = tool.index ?? i;
      if (!calls.has(index)) calls.set(index, { name: '', args: '' });
      const call = calls.get(index);
      call.id ??= tool.id;
      call.name += tool.function?.name ?? '';
      call.args += tool.function?.arguments ?? '';
      if (!call.position && call.name && (call.args || names.has(call.name))) {
        const item = { type: 'function_call', id: id('fc'), call_id: call.id || id('call'),
          status: 'in_progress', ...(names.get(call.name) ?? { name: call.name }), arguments: '' };
        call.position = add(item);
      }
      if (call.position && call.args) {
        response.output[call.position.output_index].arguments += call.args;
        event('function_call_arguments.delta', { ...call.position, delta: call.args });
        call.args = '';
      }
    }
  }
  function finish() {
    if (calls.size && [...calls.values()].some(call => !call.position)) throw Error('Incomplete call');
    if (!response.output.length && !reason) throw Error('Missing response');
    const incomplete = ['length', 'content_filter'].includes(reason);
    for (const [output_index, item] of response.output.entries()) {
      const pos = { output_index, item_id: item.id };
      item.status = incomplete ? 'incomplete' : 'completed';
      if (item.type === 'message') {
        const part = item.content[0];
        event('output_text.done', { ...pos, content_index: 0, text: part.text });
        event('content_part.done', { ...pos, content_index: 0, part });
      } else {
        event('function_call_arguments.done', { ...pos, name: item.name, arguments: item.arguments });
      }
      event('output_item.done', { output_index, item });
    }
    response.status = incomplete ? 'incomplete' : 'completed';
    if (incomplete) response.incomplete_details = { reason: reason === 'length' ? 'max_output_tokens' : reason };
    event(response.status, { response });
    return response;
  }
  return { push, finish };
}

module.exports = { translate, output };
