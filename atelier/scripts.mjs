import fs from 'node:fs';
import { join } from 'node:path';
import { digest, encode } from './common.mjs';

export function scriptFiles(folder, paths) {
  return paths.filter(path => {
    const full = join(folder, path);
    if (/(^|\/)(package\.json|bun\.lockb?|[\w.-]+\.lock|Makefile|Dockerfile)$/i.test(path)) return true;
    if (/\.(sh|bash|zsh|py|js|ts|mjs|cjs|ps1|cmd|bat|rb|exe|dll|so|jar|java|lean|wasm|tsx|jsx|fish|pl|vbs|php|lua|go|rs|swift|dylib|com)$/i.test(path)) return true;
    const data = fs.readFileSync(full);
    return (process.platform !== 'win32' && (fs.statSync(full).mode & 0o111) !== 0) ||
      data.subarray(0, 2).toString() === '#!' || /(^hooks:|(?:^|[ \t])!\x60[^\x60]+\x60|"(preinstall|postinstall)":)/m.test(data.toString());
  });
}

export function scriptHashes(folder, paths) {
  return Object.fromEntries(paths.map(path => [path, digest(fs.readFileSync(join(folder, path)))]));
}

export function scriptApproval(id, record, old, reason) {
  const { scripts } = record;
  const changed = Object.keys(scripts).filter(path => scripts[path] !== old?.scripts[path]);
  if (!changed.length) return;

  const token = digest(encode({ id, record }));
  const message = [
    reason,
    ...changed.map(path => path + '  ' + scripts[path]),
    '来源提交 ' + record.revision,
    '--approve-scripts ' + token
  ].join('\n');
  return { token, message };
}
