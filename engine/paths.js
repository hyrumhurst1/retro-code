const path = require('node:path')

// Child processes need physical paths even when Electron can read the archive.
const root = path.resolve(__dirname, '..')
const resources = path.basename(root) === 'app.asar' ? root + '.unpacked' : root
module.exports = {
  cli: path.join(resources, 'node_modules/@openai/codex/bin/codex.js'),
  finder: path.join(resources, 'finder/server.js'),
  sample: path.join(resources, 'demo/retro-code-demo')
}
