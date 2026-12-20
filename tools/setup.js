const { recommend } = require('../app/recommender/recommend.js')
const tool = 'setup_local_model'
const official = Object.freeze({
  ollama: 'https://ollama.com/download',
  nvidia: 'https://www.nvidia.com/Download/index.aspx',
  lmstudio: 'https://lmstudio.ai/download',
  llamacpp: 'https://github.com/ggml-org/llama.cpp/releases'
})

function setup({ userData, result, option, log, hardware, select, external, progress = () => {},
  pull, testModel, driverMinimum, runtimeSize }) {
  let facts, answers, picks, model, gate, retry
  const card = (step, say, options, extra) => result(tool, step, say, options, extra)
  const done = say => card('done', say)
  async function inspect() {
    const report = await hardware()
    log('check_hardware', 'done')
    return report
  }
  const room = () => Math.min(facts.diskFreeGB, facts.systemFreeGB)
  function disk() {
    const sizes = [5, 10, 25].filter(n => n <= room())
    const available = Math.floor(room())
    if (available >= 1 && available < 25 && !sizes.includes(available)) sizes.push(available)
    if (!sizes.length) throw Error('No usable disk space detected. Free space and try again.')
    return card('ask_disk', 'How much disk space can the model use?', sizes.map(n => option(String(n), 'Up to ' + n + ' GB')))
  }
  async function detect() {
    log(tool, 'detect')
    facts = await inspect()
    answers = {}
    model = picks = gate = null
    if (!facts.gpu && facts.ramGB < 8) return done('Local models will be too slow. Stay on free online models.')
    return card('ask_goal', 'What will you use the local model for?', [
      option('coding', 'Write and fix code'), option('chat', 'Chat and explain'),
      option('vision', 'Work with images'), option('unsure', 'Not sure')])
  }
  function models() {
    picks = recommend(facts, answers)
    if (!picks.length) throw Error('No listed model fits these choices. Try a different goal or disk limit.')
    return card('pick_model', 'Pick a local model.', picks.map((m, i) => option(String(i + 1),
      [m.model, m.quantization, m.downloadGB + ' GB', m.contextTokens + ' context', 'Speed ' + m.speed].join(', '))))
  }
  function approval(kind, say, url, size, command = url) {
    gate = { kind, url, size, command }
    return card(kind === 'model' ? 'pull_model' : 'install_runtime', say, [], { needs_approval: gate })
  }
  async function runtime() {
    log(tool, 'install_runtime', 'check', model.tag)
    facts = await inspect()
    const gpu = facts.gpu
    const minimum = gpu?.vendor === 'NVIDIA' && (model.minNvidiaDriver ??
      (typeof driverMinimum === 'function' ? await driverMinimum() : driverMinimum))
    if (minimum && parseFloat(gpu.driverVersion) < minimum) {
      return approval('nvidia', 'Update your NVIDIA driver to ' + minimum + ' or later on the official site.',
        official.nvidia, 'Varies by GPU. Check before downloading.')
    }
    const runtime = facts.runtimes.ollama
    if (!runtime.installed) return approval('ollama', 'Open the official site to install Ollama for local inference.',
      official.ollama, await runtimeSize?.() || 'Varies by platform. Check before downloading.')
    if (!runtime.running) throw Error('Ollama is installed but offline. Start Ollama and try again.')
    if (runtime.models.includes(model.tag)) return card('test_model', 'Already installed. Test ' + model.tag + ' and switch if it passes?',
      [option('test', 'Test and switch'), option('another', 'Pick another model')])
    if (room() < model.downloadGB) throw Error('Insufficient disk space for ' + model.tag)
    return approval('model', 'Download ' + model.model + ' into Ollama, test it and switch if it passes.',
      'https://ollama.com/library/' + model.tag, model.downloadGB + ' GB', 'ollama pull ' + model.tag)
  }
  async function verify() {
    log(tool, 'test_model', 'started', model.tag)
    progress('Testing ' + model.tag + ' in a temporary folder.')
    await testModel(userData, model.tag)
    log(tool, 'switch', 'verified', model.tag)
    await select({ source: 'ollama', model: model.tag }, true)
    return done('Verified and switched to ' + model.tag + ' on Ollama.')
  }
  async function guard(fn, recover = fn) {
    try { return await fn() } catch (e) {
      retry = recover
      log(tool, 'fix', 'failed', model?.tag)
      return card('fix', e.message, [option('retry', 'Try again'), option('another', 'Pick another model')])
    }
  }
  function pick(step, choice) {
    return guard(async () => {
      if (choice === 'another') return picks?.length ? models() : detect()
      switch (step) {
        case 'ask_goal': answers.goal = choice; return disk()
        case 'ask_disk':
          answers.diskGB = Number(choice)
          return card('ask_speed', 'What matters most?', [option('faster', 'Faster answers'),
            option('better', 'Better answers'), option('balanced', 'Balanced')])
        case 'ask_speed': answers.speed = choice; return models()
        case 'pick_model': model = picks[Number(choice) - 1]; return runtime()
        case 'fix': return guard(retry)
        case 'test_model': return guard(verify)
        case 'recheck': {
          const previous = gate.previous
          const next = await runtime()
          if (next.needs_approval?.kind === previous) throw Error('Installation was not detected.')
          return next
        }
      }
    }, ['pick_model', 'recheck'].includes(step) ? runtime : detect)
  }
  function approve(yes) {
    const { kind, url } = gate
    const step = kind === 'model' ? 'pull_model' : 'install_runtime'
    log(tool, step, yes ? 'approved' : 'skipped', model.tag)
    if (!yes) return done('Skipped. Your model has not changed.')
    return guard(async () => {
      if (kind !== 'model') {
        await external(url)
        log(tool, step, 'opened', model.tag)
        gate = { previous: kind }
        return card('recheck', 'Finish the installation on the official site. Start Ollama, then click Done.', [option('done', 'Done')])
      }
      await pull(model.tag, progress)
      if (!(await inspect()).runtimes.ollama.models.includes(model.tag)) throw Error('Ollama did not list ' + model.tag + ' after download.')
      log(tool, step, 'verified', model.tag)
      return guard(verify)
    }, runtime)
  }
  return { start: () => guard(detect), pick, approve }
}
module.exports = { setup, official }
