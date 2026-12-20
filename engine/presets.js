const presets = {
  ollama:     { name: 'Ollama', base: 'http://localhost:11434/v1', mode: 'native' },
  lmstudio:   { name: 'LM Studio', base: 'http://localhost:1234/v1', mode: 'native' },
  llamacpp:   { name: 'llama.cpp', base: 'http://localhost:8080/v1', mode: 'bridge' },
  openrouter: { name: 'OpenRouter', base: 'https://openrouter.ai/api/v1', key: 'OPENROUTER_API_KEY', mode: 'native' },
  groq:       { name: 'Groq', base: 'https://api.groq.com/openai/v1', key: 'GROQ_API_KEY', mode: 'native' },
  gemini:     { name: 'Gemini', base: 'https://generativelanguage.googleapis.com/v1beta/openai', key: 'GEMINI_API_KEY', mode: 'bridge' },
  mistral:    { name: 'Mistral', base: 'https://api.mistral.ai/v1', key: 'MISTRAL_API_KEY', mode: 'bridge' },
  github:     { name: 'GitHub Models', base: 'https://models.github.ai/inference', key: 'GITHUB_TOKEN', mode: 'bridge' },
  nvidia:     { name: 'NVIDIA', base: 'https://integrate.api.nvidia.com/v1', key: 'NVIDIA_API_KEY', mode: 'bridge',
                defaultModel: 'nvidia/nemotron-3.5-lightning-30b-a3b' },
  sambanova:  { name: 'SambaNova', base: 'https://api.sambanova.ai/v1', key: 'SAMBANOVA_API_KEY', mode: 'bridge' },
  cloudflare: { name: 'Cloudflare Workers AI', base: 'https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/v1', key: 'CLOUDFLARE_API_TOKEN', mode: 'bridge' },
  huggingface:{ name: 'Hugging Face', base: 'https://router.huggingface.co/v1', key: 'HF_TOKEN', mode: 'native-first' },
  // Optional paid-plan path: the engine's built-in OpenAI provider, signed in by Codex's own ChatGPT login.
  // RETRO CODE never handles the token. Never offered by keep_free.
  codex:      { name: 'Your ChatGPT plan (Codex)', mode: 'codex-plan', paid: true }
};

// Sources that cost nothing. keep_free and the finder only ever choose from this list.
const freeSources = Object.keys(presets).filter(source => !presets[source].paid);

function select({ source, model, accountId = process.env.CLOUDFLARE_ACCOUNT_ID }) {
  if (!Object.hasOwn(presets, source)) throw Error('Unknown source');
  const preset = presets[source];
  model ??= preset.defaultModel;
  if (preset.paid) {
    // Model is optional here: Codex picks its default for the plan.
    if (model !== undefined && (typeof model !== 'string' || !model.trim() || /[\x00-\x1f\x7f]/.test(model))) throw Error('Invalid model');
    return { ...preset, model, id: 'openai' };
  }
  if (typeof model !== 'string' || !model.trim() || /[\x00-\x1f\x7f]/.test(model)) throw Error('Invalid model');
  let base = preset.base;
  if (source === 'cloudflare') {
    if (!/^[a-zA-Z0-9_-]+$/.test(accountId || '')) throw Error('Invalid Cloudflare account ID');
    base = base.replace('{CLOUDFLARE_ACCOUNT_ID}', accountId);
  }
  return { ...preset, base, model, id: 'rc-' + source };
}

module.exports = { presets, select, freeSources };
