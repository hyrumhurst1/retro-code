const { find_free_models } = require('./index');

async function main() {
  const { checkedAt, rows, checks, freeRequestsLeft } = await find_free_models();
  console.log('RETRO CODE by Hyrum Hurst | ' + checkedAt);
  for (const check of checks.filter(c => c.method === 'models')) {
    const list = rows.filter(r => r.source === check.source);
    console.log('\n' + check.source + ' | ' + (check.ok ? list.length : 'Unavailable'));
    for (const row of list) console.log('  ' + row.model + ' | ' + row.access + ' | Context ' + (row.context ?? 'unknown'));
  }
  if (freeRequestsLeft !== null) console.log('OpenRouter free requests left', freeRequestsLeft);
  console.log('\nPage reachability only');
  for (const c of checks.filter(c => c.method === 'page')) console.log(c.source, c.status ?? 'Unavailable');
  if (!checks.find(c => c.source === 'openrouter').ok) process.exitCode = 1;
}

main().catch(() => { console.error('Finder failed. Check the data directory.'); process.exitCode = 1; });
