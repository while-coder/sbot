const fs = require('node:fs');
const path = require('node:path');

const manifests = [
  'package.json',
  'packages/apps/admin/package.json',
  'packages/apps/desktop/package.json',
  'packages/apps/sbot-vscode/package.json',
  'packages/backend/sbot/package.json',
];

function syncVersions(version, checkOnly = false) {
  if (!/^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/.test(version)) {
    throw new Error('无效版本号 ' + version);
  }
  const changes = [];
  for (const file of manifests) {
    const target = path.resolve(__dirname, '..', file);
    const content = fs.readFileSync(target, 'utf8');
    if (JSON.parse(content).version === version) continue;
    const updated = content.replace(/("version"\s*:\s*")[^"]*"/, (_, prefix) => prefix + version + '"');
    if (JSON.parse(updated).version !== version) throw new Error(file + ' 缺少 version');
    changes.push({ file, target, updated });
  }
  if (checkOnly && changes.length) {
    throw new Error('请运行 pnpm sync:versions 同步 ' + changes.map(change => change.file).join(', '));
  }
  for (const { target, updated } of changes) fs.writeFileSync(target, updated);
  return changes.map(change => change.file);
}

if (require.main === module) {
  const version = require('../package.json').version;
  syncVersions(version, process.argv[2] === '--check');
  console.log('SBot v' + version + ' 版本一致');
}

module.exports = syncVersions;
