const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const { structuredPatch, parsePatch, reversePatch, applyPatch } = require('diff')
const { writeFile } = require('../engine/tools')

const protectedPart = /^(?:\.git|\.agents|\.codex|\.ssh|\.env.*|node_modules|.*\.(pem|key)|credentials.*)$/i
async function check(root, name) {
  if (!name || path.isAbsolute(name) || name.includes(':')) throw Error('Invalid file')
  let file = root
  for (const part of name.split(/[\\/]/)) {
    if (!part || protectedPart.test(part) || /[. ]$|[\x00-\x1f]/.test(part)) throw Error('Protected path')
    file = path.join(file, part)
    const info = await fs.lstat(file)
    if (info.isSymbolicLink() || (info.isFile() && info.nlink !== 1)) throw Error('Linked file')
  }
  if (await fs.realpath(file) !== file) throw Error('Unsafe path')
  return file
}
async function read(root, name) {
  const file = await check(root, name)
  const stat = await fs.stat(file)
  if (!stat.isFile() || stat.size > 2 ** 20) throw Error('Select a small text file')
  const buf = await fs.readFile(file)
  if (buf.includes(0) || !require('node:buffer').isUtf8(buf)) throw Error('Binary file')
  return buf.toString()
}

// Arbitrary scripts can open paths that don't appear in their command line.
// Only pre-approve operations whose arguments we can prove are workspace-local.
async function inside(root, command) {
  if (/^(?:pwd|Get-Location|ls|dir|Get-ChildItem|echo [a-z0-9 _.-]+)$/i.test(command)) return true
  const match = /^(?:cat|type|Get-Content|Get-Item|Test-Path|head|tail|ls|dir|Get-ChildItem) (?:\.([\\/]))?([a-z0-9_][a-z0-9_./\\-]*)$/i.exec(command)
  if (!match) return false
  try { await check(root, match[2]); return true } catch { return false }
}
async function archive(file) {
  const dir = path.join(os.homedir(), 'Archive')
  const to = path.join(dir, '2-maybe', 'retro-code-' + randomUUID(), path.basename(file))
  await fs.mkdir(path.dirname(to), { recursive: true })
  await fs.rename(file, to)
  await fs.appendFile(path.join(dir, 'moves.log'), JSON.stringify({ date: new Date(), file, to }) + '\n')
}
function review(root) {
  const pending = new Map()
  function view() {
    return [...pending].map(([name, { before, after }]) => ({
      name, hunks: structuredPatch(name, name, before ?? '', after ?? '', '', '', { context: 4 }).hunks
    }))
  }
  async function edit(change) {
    const name = path.relative(root, change.path)
    const after = await read(root, name)
    const prior = pending.get(name)
    const before = change.kind.type === 'add' ? null : applyPatch(after, reversePatch(parsePatch(change.diff)[0]))
    if (before === false || (prior && prior.after !== before)) throw Error('File changed externally')
    const original = prior ? prior.before : before
    if (original === after) pending.delete(name)
    else pending.set(name, { before: original, after })
  }
  async function decide(name, undo) {
    for (const [key, { before, after }] of pending) {
      if (name && name !== key) continue
      if (undo) {
        if (await read(root, key) !== after) throw Error('File changed externally')
        if (before === null) await archive(await check(root, key))
        else await writeFile(root, key, before)
      }
      pending.delete(key)
    }
    return view()
  }
  // The shell reports an exit status, not write_file events. Snapshot small
  // project text files around approved shell commands for the same review UI.
  let snapshot
  async function texts() {
    const files = new Map()
    let budget = 16 * 1024 * 1024, remaining = 2000
    async function walk(dir) {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      for (const entry of entries) {
        if (--remaining < 0 || budget <= 0) return false
        if (protectedPart.test(entry.name) || entry.isSymbolicLink()) continue
        const name = path.relative(root, path.join(dir, entry.name))
        if (entry.isDirectory()) {
          if (!await walk(await check(root, name))) return false
        } else if (entry.isFile() && /\.(html?|css|[cm]?[jt]sx?|json|md|txt|svg|py|go|rs|toml|ya?ml|sql)$/i.test(name)) {
          const text = await read(root, name).catch(() => null)
          if (text != null) { files.set(name, text); budget -= Buffer.byteLength(text) }
        }
      }
      return true
    }
    return await walk(root) ? files : null
  }
  async function beforeCommand() { snapshot = await texts().catch(() => null) }
  async function afterCommand() {
    if (snapshot === undefined) return true
    const old = snapshot
    snapshot = undefined
    const next = old && await texts().catch(() => null)
    if (!next) return false
    for (const [name, text] of next) {
      const prior = pending.get(name)
      const before = old.get(name) ?? null
      if (before === text || (prior && prior.after !== before)) continue
      const original = prior ? prior.before : before
      if (original === text) pending.delete(name)
      else pending.set(name, { before: original, after: text })
    }
    return [...old.keys()].every(name => next.has(name))
  }
  return { view, edit, decide, beforeCommand, afterCommand }
}
module.exports = { check, inside, read, review, archive, protectedPart }
