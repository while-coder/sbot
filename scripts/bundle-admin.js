const fs = require('node:fs');
const path = require('node:path');

const source = path.resolve(__dirname, '../packages/apps/admin/dist');
const target = path.resolve('dist/webui');
fs.accessSync(path.join(source, 'index.html'));
fs.rmSync(target, { recursive: true, force: true });
fs.cpSync(source, target, { recursive: true });
