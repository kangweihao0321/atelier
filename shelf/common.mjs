import fs from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';

export const project = 'kangweihao0321/skill-shelf';
export const official = `https://github.com/${project}.git`;
export const exists = path => Boolean(fs.lstatSync(path, { throwIfNoEntry: false }));
export const read = path => fs.readFileSync(path, 'utf8');
export const json = (path, fallback) => exists(path) ? JSON.parse(read(path)) : fallback;
export const encode = value => JSON.stringify(value, null, 2) + '\n';
export const digest = data => createHash('sha256').update(data).digest('hex');
export const remove = path => fs.rmSync(path, { recursive: true, force: true, maxRetries: 3 });
export const mkdir = path => fs.mkdirSync(path, { recursive: true });
export function write(path, data) {
  mkdir(dirname(path));
  fs.writeFileSync(path, data);
}

export function check(condition, message) {
  if (!condition) throw new Error(message);
}

export function validName(name) {
  check(typeof name === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)
    && !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name), `无效名称 ${name}`);
  return name;
}

export function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', timeout: 180000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
}

export function clone(url, destination) {
  git(dirname(destination), '-c', 'core.autocrlf=false', 'clone', '--quiet', '--no-tags',
    '--depth=1', '--single-branch', '--branch=main', '--', url, destination);
  return git(destination, 'rev-parse', 'HEAD');
}

export function files(root, relative = '') {
  const path = join(root, relative);
  const stat = fs.lstatSync(path);
  check(!stat.isSymbolicLink(), `目录含链接，已停止处理 ${path}`);
  if (stat.isFile()) return [relative];
  check(stat.isDirectory(), `不支持的文件类型 ${path}`);
  return fs.readdirSync(path).sort().flatMap(name =>
    files(root, relative ? relative + '/' + name : name));
}

export function copyFiles(source, target, paths) {
  for (const path of paths) {
    const destination = join(target, path);
    mkdir(dirname(destination));
    fs.copyFileSync(join(source, path), destination, fs.constants.COPYFILE_EXCL);
  }
}

export function fingerprint(root, include = () => true) {
  const entries = files(root).filter(include).map(name => [name, digest(fs.readFileSync(join(root, name)))]);
  return digest(encode(entries));
}

export function findRepo(start) {
  let current = resolve(start);
  while (!exists(join(current, 'shelf.yaml'))) {
    if (dirname(current) === current) return null;
    current = dirname(current);
  }
  return current;
}

export async function ask(question) {
  if (!process.stdin.isTTY) return false;
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await prompt.question(question + ' [y/N] ');
    return /^(y|yes|是)$/i.test(answer.trim());
  } finally {
    prompt.close();
  }
}
