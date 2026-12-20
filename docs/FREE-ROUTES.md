# Free routes to AI models

Running table, updated as RETRO CODE is built. "Today" means 19 Dec 2026. Sources and caveats: `RESEARCH.md`.
Status key: **live** (checked today by a real call or live list), **listed** (provider docs say so, not called by us), **unclear** (sources conflict), **closed** (does not work for us).

| Route | What's free | Limits (only as published) | Account | Privacy | Status today | In RETRO CODE |
|---|---|---|---|---|---|---|
| Ollama (local) | Any open model you download | Your PC's speed and memory | None | Stays on your PC | **live** (running here, v0.40.19) | Yes, default no-account route |
| LM Studio (local) | Any open model you download | Your PC | None | Stays on your PC | **listed** (installed here, server not running) | Yes |
| llama.cpp `llama-server` (local) | Any GGUF model | Your PC | None | Stays on your PC | **listed** | Yes, via bridge if needed |
| OpenRouter `:free` models | 18 zero-priced models today (GLM 5.3, Nemotron 3 Ultra, Gemma 4, Intellect-4 and others), plus the `openrouter/free` router | 20 per minute; 50 per day under $10 bought, 1,000 per day after $10 | Free account and key | Free use may be logged by the model maker | **live** (model list read today) | Yes, recommended online route |
| OpenRouter stealth models | Unnamed lab models, free for a few weeks | Same as `:free` | Free account and key | Logged for feedback and training | **listed** (none open in today's list) | Finder flags new ones |
| NVIDIA build.nvidia.com (NIM API) | Hosted Nemotron and other open models (33 in today's public list, incl. Nemotron 3 Ultra 550B, Nemotron 3.5 Lightning and Super VL) | Trial rate limits per model, not published; shown on the site. Forum users report 40 per minute. The old 1,000-credit system was retired | Free NVIDIA account and key | Not checked | **live** (model list read today) | Yes, via bridge, key `NVIDIA_API_KEY` |
| Nemotron on OpenRouter | Nemotron 3 Ultra, 3.5 Lightning, 3.5 Super VL, 3 Nano Omni as `:free` | Same as OpenRouter `:free` | Free account and key | May be logged | **live** | Yes (OpenRouter preset) |
| SambaNova Cloud | Hosted open models, very fast | $5 starter credit, no card (plans page); free rate limits conflict (20 to 30 per minute, some say 20 per day) | Account | Not checked | **unclear** (API reachable today) | Yes, via bridge, key `SAMBANOVA_API_KEY` |
| Cloudflare Workers AI | Open models at the edge | 10,000 Neurons per day, shared across models, resets 00:00 UTC | Cloudflare account, API token and account id | Not checked | **listed** | Yes, via bridge, key `CLOUDFLARE_API_TOKEN` |
| Hugging Face Inference Providers | Many hosted models through one router | $0.10 of credit per month on free accounts (PRO $2) | Free account and token | Per provider | **listed** (router reachable today) | Yes, key `HF_TOKEN`; router speaks Responses per a HF blog (verify) |
| Together AI | Hosted open models | Official pages conflict: "no free trial" vs $1 or $25 trial credit | Account | Not checked | **unclear** | Finder only, until a test call works |
| Groq free plan | Hosted open models, very fast | Per-model limits on the console page; guides disagree on numbers | Free account, no card | Docs say no retention by default | **listed** | Yes |
| Google AI Studio (Gemini API) | Gemini models on the free tier | Shown per project in AI Studio; not published as fixed numbers | Google account and key | Free use may be used to improve products and read by reviewers (not in EEA, CH, UK) | **listed** | Yes, via bridge |
| Mistral Experiment plan | Free-tier Mistral models | 1 request per second, 500,000 tokens per minute, 1 billion per month | Account, phone check, opt in to training | Used for training | **unclear** (one 2026 source says free now returns 402) | Yes, if the test call works |
| GitHub Models | Hosted models from several labs | Copilot Free: 150 per day low tier, 50 per day high tier | GitHub account and token | Not checked | **listed** (one article claims it was retired) | Yes, if the test call works |
| Cerebras | Fast hosted open models | Free Trial per-model limits | Account, card likely | Not checked | **unclear** (open free tier may have ended July 2026) | Finder only |
| OpenCode Zen free models | 11 free models in the OpenCode app | Not published | None inside the OpenCode app | Per model | **closed** for outside apps: calls return HTTP 429 "Free models work in OpenCode" | No. Docs mention OpenCode as a separate free option |
| Student credits (Azure, Mistral, YC pack and others) | Credit amounts vary | Apply and wait | Student proof | Per provider | **unclear** (amounts from aggregator sites) | Finder lists as leads |
| Startup credits (Google, OpenAI, AWS, Microsoft) | Up to large amounts | Apply and wait | Company | Per provider | **unclear** | Finder lists as leads |

Trend to watch (Dec 2026 roundups): providers are tightening freebies, several now return HTTP 402 until billing is added. The finder re-checks every route instead of trusting this table.
