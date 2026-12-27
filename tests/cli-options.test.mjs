import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('explicit link adoption is only available for updates', () => {
  const help = spawnSync(process.execPath, ['bin/skill-shelf.mjs', '--help'], { encoding: 'utf8' });
  assert.match(help.stdout, /--adopt-links/);
  const result = spawnSync(process.execPath, ['bin/skill-shelf.mjs', 'list', '--adopt-links'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--adopt-links.*update/);
});
