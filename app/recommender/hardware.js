import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify, stripVTControlCharacters } from 'node:util';
import { statfs, readFile, readdir, readlink } from 'node:fs/promises';
import { resolve, basename } from 'node:path';
import { getTier } from './recommend.js';

const exec = promisify(execFile);
const GiB = 2 ** 30;
const round = n => Math.round(n * 100) / 100;
const read = async path => (await readFile(path, 'utf8').catch(() => '')).trim();

async function run(file, ...args) {
  try {
    const { stdout, stderr } = await exec(file, args, { windowsHide: true, timeout: 6000 });
    return stripVTControlCharacters(stdout || stderr).trim();
  } catch {
    return null;
  }
}

async function disk(path) {
  try {
    const { bavail, bsize } = await statfs(path);
    return Math.floor(bavail * bsize / 1e7) / 100;
  } catch {
    return null;
  }
}

function vendor(name = '') {
  return /nvidia/i.test(name) ? 'NVIDIA' : /amd|radeon|advanced micro devices/i.test(name) ? 'AMD'
    : /intel/i.test(name) ? 'Intel' : /apple/i.test(name) ? 'Apple' : null;
}

export function parseNvidia(csv) {
  const gpus = [];
  for (const row of csv?.split(/\r?\n/) ?? []) {
    const match = row.match(/^(.+),\s*(\d+)\s*MiB,\s*(.+)$/i);
    if (!match) continue;
    const [, name, mib, driverVersion] = match;
    // Account for small driver reservations when assigning nominal card capacity.
    const gb = Number(mib) / 1024;
    const vramGB = Math.ceil(gb) - gb <= 0.25 ? Math.ceil(gb) : round(gb);
    gpus.push({ vendor: 'NVIDIA', name, vramGB, reportedMiB: +mib, driverVersion });
  }
  return gpus;
}

async function windows() {
  const raw = await run('powershell.exe', '-NoProfile', '-NonInteractive', '-Command',
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8; ' +
    '$sys = Get-CimInstance Win32_OperatingSystem; ' +
    '$cards = @(Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,DriverVersion); ' +
    '$memory = (Get-CimInstance Win32_PhysicalMemory | Measure-Object Capacity -Sum).Sum; ' +
    '@{name=$sys.Caption; version=$sys.Version; cards=$cards; memory=$memory} | ConvertTo-Json -Compress');
  const info = JSON.parse(raw) ?? {};
  const gpus = (info.cards ?? []).map(card => ({
    vendor: vendor(card.Name), name: card.Name, driverVersion: card.DriverVersion,
    // AdapterRAM is a 32-bit field. A saturated value cannot establish a GPU tier.
    vramGB: card.AdapterRAM && card.AdapterRAM < 0xfff00000 ? round(card.AdapterRAM / GiB) : null
  }));
  return { name: info.name, version: info.version, ramGB: info.memory / GiB, gpus };
}

async function mac() {
  const [raw, version, arm] = await Promise.all([
    run('system_profiler', 'SPDisplaysDataType', '-json'), run('sw_vers', '-productVersion'),
    run('sysctl', '-n', 'hw.optional.arm64')
  ]);
  const unified = process.arch === 'arm64' || arm === '1';
  const gpus = (JSON.parse(raw)?.SPDisplaysDataType ?? []).map(card => {
    const name = card.sppci_model || card._name || '';
    const size = card.spdisplays_vram?.match(/([\d.]+)\s*(GB|MB)/i);
    return { vendor: vendor(name), name, driverVersion: card.spdisplays_driver_version || null,
      vramGB: unified ? round(os.totalmem() / GiB) : size ? +size[1] / (/MB/i.test(size[2]) ? 1024 : 1) : null };
  });
  return { name: 'macOS', version, unified, gpus };
}

async function linux() {
  const release = await read('/etc/os-release');
  const gpus = [];
  for (const id of await readdir('/sys/class/drm').catch(() => [])) {
    if (!/^card\d+$/.test(id)) continue;
    const device = '/sys/class/drm/' + id + '/device';
    const pci = (await read(device + '/uevent')).match(/^PCI_SLOT_NAME=(.+)$/m)?.[1];
    const label = pci && await run('lspci', '-s', pci);
    const name = label?.replace(/^.*?controller:\s*/i, '') || id;
    const bytes = Number(await read(device + '/mem_info_vram_total'));
    const driver = basename(await readlink(device + '/driver').catch(() => ''));
    gpus.push({ name, vendor: ({ '0x1002': 'AMD', '0x10de': 'NVIDIA', '0x8086': 'Intel' })[await read(device + '/vendor')] ?? vendor(name),
      vramGB: bytes ? round(bytes / GiB) : null,
      driverVersion: await read(device + '/driver/module/version') || (driver && await run('modinfo', '-F', 'version', driver)) || null });
  }
  return { name: release.match(/^PRETTY_NAME="?([^"\n]+)/m)?.[1] || 'Linux', version: os.release(), gpus };
}

async function localJson(port, path) {
  try {
    const response = await fetch('http://127.0.0.1:' + port + path, {
      redirect: 'error', signal: AbortSignal.timeout(2000)
    });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

async function runtime(cli, arg, port, path, field) {
  const [version, api] = await Promise.all([run(cli, arg), localJson(port, path)]);
  const running = Array.isArray(api?.[field]);
  const models = running ? api[field].map(m => m?.name || m?.id || m?.model).filter(Boolean) : [];
  return { installed: version !== null || running, cli: version !== null,
    version: version?.match(/(?:\d+\.\d+\.\d+[\w.-]*|CLI commit: \w+)/i)?.[0] ?? null, running, models };
}

async function llamaServer() {
  const [info, props, processes] = await Promise.all([
    runtime('llama-server', '--version', 8080, '/v1/models', 'data'),
    localJson(8080, '/props'),
    process.platform === 'win32' ? run('tasklist', '/FI', 'IMAGENAME eq llama-server.exe', '/NH')
      : run('pgrep', '-x', 'llama-server')
  ]);
  const active = process.platform === 'win32' ? /llama-server\.exe/i.test(processes) : Boolean(processes);
  const api = Boolean(props?.default_generation_settings || props?.build_info && props?.model_path);
  return { ...info, installed: info.cli || active || api, running: active || api,
    models: api || active ? info.models : [] };
}

export async function checkHardware(folder = process.cwd()) {
  const system = process.platform === 'win32' ? (process.env.SystemDrive || 'C:') + '\\' : '/';
  const detect = { win32: windows, darwin: mac, linux }[process.platform];
  const [host, csv, systemFreeGB, diskFreeGB, ollama, lmStudio, llamaCpp] = await Promise.all([
    detect?.().catch(() => ({})) ?? {},
    run('nvidia-smi', '--query-gpu=name,memory.total,driver_version', '--format=csv'),
    disk(system), disk(resolve(folder)),
    runtime('ollama', '--version', 11434, '/api/tags', 'models'),
    runtime('lms', 'version', 1234, '/v1/models', 'data'), llamaServer()
  ]);
  const nvidia = parseNvidia(csv);
  const gpus = nvidia.concat((host.gpus ?? []).filter(card => !nvidia.length || card.vendor !== 'NVIDIA'));
  gpus.sort((a, b) => (b.vramGB ?? 0) - (a.vramGB ?? 0));
  const ramGB = host.ramGB || round(os.totalmem() / GiB);
  const facts = {
    os: { name: host.name || os.type(), version: host.version || os.release() },
    cpu: os.cpus()[0]?.model.trim() ?? null, ramGB, freeRamGB: round(os.freemem() / GiB),
    systemFreeGB, diskFreeGB, gpus, gpu: gpus[0] ?? null,
    unified: Boolean(host.unified), vramGB: host.unified ? ramGB : gpus[0]?.vramGB ?? 0,
    runtimes: { ollama, lmStudio, llamaCpp }
  };
  return { ...facts, tier: getTier(facts) };
}

if (import.meta.main) console.log(JSON.stringify(await checkHardware(process.argv[2]), null, 2));
