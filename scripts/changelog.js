const fs = require('node:fs');
const path = require('node:path');

module.exports = function releaseNotes(version) {
  const contents = fs.readFileSync(path.join(__dirname, '../CHANGELOG.md'), 'utf8');
  const sections = contents.split(/^##[ \t]+/m).slice(1);
  const section = sections.find(text => text.split('\n', 1)[0].trim() === version);
  return section ? section.split('\n').slice(1).join('\n').trim() : '';
};
