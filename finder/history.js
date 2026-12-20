const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

async function latest(userData, kind) {
  const dir = path.join(userData, 'finder-history');
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const files = (await fs.readdir(dir)).filter(f => f.endsWith('.' + kind + '.json')).sort().reverse();
  let previous;
  for (const file of files) {
    try {
      previous = JSON.parse(await fs.readFile(path.join(dir, file), 'utf8'));
      if (Array.isArray(previous.baseline) && (kind !== 'offers' || previous.feedState)) break;
    } catch { /* An incomplete snapshot is not a valid comparison. */ }
    previous = null;
  }
  return previous;
}

async function record(userData, kind, result, { feedState, previous } = {}) {
  const dir = path.join(userData, 'finder-history');
  if (!feedState) previous = await latest(userData, kind);
  const checkedAt = new Date().toISOString();
  const key = row => row.link || row.source + '/' + row.model;
  const old = new Map(previous?.baseline.map(row => [key(row), row]));
  const current = new Map(result.rows.map(row => [key(row), row]));
  const failed = new Set(result.checks.filter(c => !c.ok).map(c => c.source));
  const gone = [];
  // Keep the last successful list during outages to avoid phantom changes.
  for (const [id, row] of old) {
    if (current.has(id)) continue;
    if (failed.has(row.source)) current.set(id, row);
    else gone.push(row);
  }
  const snapshot = { checkedAt, ...result, newSinceLastRun: previous ? result.rows.filter(r => !old.has(key(r))) : [],
    goneSinceLastRun: gone };
  const name = checkedAt.replaceAll(':', '-') + '-' + randomUUID() + '.' + kind + '.json';
  await fs.writeFile(path.join(dir, name), JSON.stringify({ ...snapshot, baseline: [...current.values()], feedState }),
    { flag: 'wx', mode: 0o600 });
  return snapshot;
}

module.exports = { latest, record };
