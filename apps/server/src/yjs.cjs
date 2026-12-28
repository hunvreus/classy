// y-websocket/bin/utils uses the CommonJS export. Use that same instance for
// the editor anchors, agent handlers and room code in the combined Node build.
module.exports = require('node:module').createRequire(process.cwd() + '/package.json')('yjs')
