import tiers from './tiers.json' with { type: 'json' };
import catalog from './recommended-local-models.json' with { type: 'json' };

function capacity(value) {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

export function getTier({ ramGB, vramGB, unified } = {}) {
  const type = unified ? 'apple' : 'gpu';
  return tiers.findLast(t => (t.type === type || t.type === 'cpu') &&
    capacity(ramGB) >= t.ramGB && (t.type !== 'gpu' || capacity(vramGB) >= t.vramGB))?.id ?? null;
}

export function recommend(hardware = {}, answers = {}) {
  const id = getTier(hardware);
  if (!id) return [];
  const { type } = tiers.find(t => t.id === id);
  const { goal = 'unsure', speed = 'balanced', diskGB = Infinity } = answers;
  const free = hardware.diskFreeGB === undefined ? Infinity : capacity(hardware.diskFreeGB);
  const limit = Math.min(free, diskGB === Infinity ? Infinity : capacity(diskGB));
  const available = type === 'gpu' ? hardware.vramGB : hardware.ramGB - 4;
  const eligible = catalog.filter(m => m.minRamGB <= hardware.ramGB &&
    m.minVramGB <= available && m.downloadGB <= limit &&
    (goal === 'unsure' || m.goals.includes(goal)));

  // Keep one quantisation per model. Prefer curated matches, then smaller-tier fallbacks.
  const distance = m => Math.abs(m.minVramGB - available * 0.78);
  const compare = (a, b) => {
    const tierOrder = Number(b.tiers.includes(id)) - Number(a.tiers.includes(id));
    if (tierOrder) return tierOrder;
    if (speed === 'faster') return a.downloadGB - b.downloadGB;
    if (speed === 'better') return b.downloadGB - a.downloadGB;
    return distance(a) - distance(b);
  };
  const ranked = eligible.sort(compare);
  const picks = [];
  for (const m of ranked) {
    if (picks.some(p => p.model === m.model)) continue;
    picks.push({ ...m, goals: [...m.goals], tiers: [...m.tiers], sources: { ...m.sources } });
    if (picks.length === 3) break;
  }
  return picks;
}
