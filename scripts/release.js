#!/usr/bin/env node
const { execFileSync } = require('node:child_process');
const readline = require('node:readline');
const path = require('node:path');
const syncVersions = require('./sync-versions');
const releaseNotes = require('./changelog');

const root = path.resolve(__dirname, '..');

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function checkWorkspace() {
  if (git('status', '--porcelain')) throw new Error('工作区有未提交改动，请先处理');
  const branch = git('branch', '--show-current');
  if (!branch) throw new Error('请先切换到发布分支');
  return branch;
}

function bumpVersion(version, type) {
  const [major, minor, patch] = version.split(".").map(Number);
  if (type === "major") return `${major + 1}.0.0`;
  if (type === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

function ask(prompt) {
  const input = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    let settled = false;
    const finish = (answer) => {
      if (settled) return;
      settled = true;
      resolve(answer);
    };
    input.once("close", () => finish(undefined));
    input.question(prompt, (answer) => {
      finish(answer);
      input.close();
    });
  });
}

function printHelp() {
  console.log(`Usage:
  pnpm release                使用当前版本创建 tag
  pnpm release patch          升级补丁版本
  pnpm release minor|major    升级次版本或主版本
  pnpm release 0.2.0          使用指定版本`);
}

async function main() {
  const arg = process.argv[2];
  if (arg === '-h' || arg === '--help') return printHelp();
  if (process.argv.length > 3) throw new Error('只接受一个版本参数');

  const current = require('../package.json').version;
  const version = ['major', 'minor', 'patch'].includes(arg) ? bumpVersion(current, arg) : arg || current;
  if (!/^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/.test(version)) throw new Error('无效版本号 ' + version);
  const branch = checkWorkspace();
  const head = git('rev-parse', 'HEAD');
  if (version === current) syncVersions(version, true);
  const tag = 'v' + version;
  const ref = 'refs/tags/' + tag;
  const localTag = git('tag', '--list', '--format=%(objectname)', tag);
  const [remoteTag] = git('ls-remote', '--refs', 'origin', ref).split('\t');
  console.log(branch + ' → origin  v' + current + ' → ' + tag);
  console.log('Desktop / Server / VS Code');
  if (!releaseNotes(version)) console.warn('CHANGELOG.md 缺少 ## ' + version + '，将使用默认说明');
  if (localTag || remoteTag) {
    const locations = [localTag && '本地', remoteTag && 'origin'].filter(Boolean).join('、');
    const answer = await ask(`${tag} 已存在（${locations}）。删除后重新打 tag 并推送？[y/N] `);
    if (answer?.trim().toLowerCase() !== 'y') throw new Error('已取消发版');
  } else if (await ask('回车确认发版，Ctrl+C 取消...') !== '') {
    throw new Error('已取消发版');
  }
  if (checkWorkspace() !== branch || git('rev-parse', 'HEAD') !== head) {
    throw new Error('确认期间分支或提交发生变化');
  }
  if (version !== current) {
    const files = syncVersions(version);
    git('commit', '-m', 'chore(release): ' + tag, '--', ...files);
  }
  if (localTag) git('update-ref', '-d', ref, localTag);
  git('tag', '-a', tag, '-m', tag);
  if (remoteTag) git('push', `--force-with-lease=${ref}:${remoteTag}`, 'origin', '--delete', ref);
  try {
    git('push', '--atomic', 'origin', 'refs/heads/' + branch, ref);
  } catch (error) {
    if (!remoteTag) throw error;
    throw new Error(`已删除 origin 上的 ${tag}，新 tag 已在本地创建，但推送失败。修复问题后可重新运行 pnpm release ${version}。\n${error.message}`);
  }
  console.log('已推送 ' + tag + '，GitHub Actions 将构建 Desktop、Server 和 VS Code');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
