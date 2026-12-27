import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect, withCatalog } from '../shelf/catalog.mjs';
import { adaptEntry } from '../shelf/pstack.mjs';
import { git, read, remove, write } from '../shelf/common.mjs';

function fixture(t) {
  const base = fs.mkdtempSync(join(tmpdir(), 'skill-references-'));
  t.after(() => remove(base));
  const mirror = join(base, 'pstack');
  const skills = join(mirror, 'pstack/skills');
  const entry = (name, text) => write(join(skills, name, 'SKILL.md'),
    '---\nname: ' + name + '\ndescription: Reference fixture\n---\n' + text + '\n');
  write(join(mirror, 'pstack/LICENSE'), 'MIT');
  entry('poteto-mode', [
    'Use **unslop**. Before review → **no-comments**.',
    '## Principles',
    '- **Test Behavior, Not Implementation.** Check behavior.',
    '## Other',
    '- **Not a Principle.** No match.'
  ].join('\n'));
  entry('poteto-help', '[`/tdd`](../tdd/SKILL.md) and [`/teach`](../teach/SKILL.md)');
  entry('principle-test-behavior-not-implementation', 'Example');
  entry('sample', 'This unrelated text mentions Cursor and a Task.');
  for (const name of ['unslop', 'no-comments', 'teach', 'tdd', 'why', 'how']) entry(name, name);
  const playbook = join(skills, 'poteto-mode/playbooks/bug-fix.md');
  write(playbook, read('skills/poteto-mode/playbooks/bug-fix.md'));
  git(mirror, 'init', '-b', 'main');
  git(mirror, 'add', '-A');
  git(mirror, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.com',
    '-c', 'commit.gpgSign=false', 'commit', '-m', 'fixture');
  const sources = { pstack: { path: 'pstack/skills', repository: 'cursor/plugins' } };
  return withCatalog({ sources, bundled: true }, base, catalog => catalog);
}

test('catalog distinguishes required, optional, client and help references', async t => {
  const catalog = await fixture(t);
  const mode = catalog.get('pstack/poteto-mode');
  assert.ok(mode.dependencies.includes('pstack/unslop'));
  assert.ok(mode.optional.includes('pstack/no-comments'));
  assert.ok(mode.optional.includes('pstack/tdd'));
  assert.ok(mode.optional.includes('pstack/principle-test-behavior-not-implementation'));
  assert.ok(!mode.optional.includes('pstack/principle-not-a-principle'));
  assert.match(mode.capabilities.join(' '), /poteto-agent/);
  assert.deepEqual(catalog.get('pstack/poteto-help').dependencies, []);
  assert.ok(catalog.get('pstack/poteto-help').optional.includes('pstack/teach'));
});

test('adaptation uses reviewed names even when upstream mentions different tools', async t => {
  const catalog = await fixture(t);
  for (const name of ['sample', 'poteto-mode']) {
    const item = catalog.get('pstack/' + name);
    adaptEntry(item, item.folder);
    assert.equal(read(join(item.folder, 'SKILL.md')).includes('adapters/pstack.md'), name === 'poteto-mode');
  }
});

test('removal reports the caller, relevant playbook and affected role even on retained skills', async t => {
  const { checkDependencies } = await import('../shelf/references.mjs');
  const catalog = await fixture(t);
  const previous = Object.fromEntries(catalog);
  const retained = [...catalog.values()].filter(item => !['tdd', 'no-comments'].includes(item.name));
  const selected = new Set(retained.map(item => item.id));
  const notes = new Set();
  checkDependencies(retained, selected, notes, previous);
  const report = [...notes].join('\n');
  assert.match(report, /poteto-mode.*tdd.*bug-fix\.md/);
  assert.match(report, /no-comments.*comment-sicko/);
  assert.match(report, /poteto-help.*tdd/);
  selected.delete('pstack/unslop');
  assert.throws(() => checkDependencies(retained, selected, notes, previous), /poteto-mode.*缺少必需项.*unslop/);
});

test('same-name references in playbooks, guides and invocations round-trip without rewriting unrelated prose', async t => {
  const { rewriteReferences } = await import('../shelf/references.mjs');
  const catalog = await fixture(t);
  const item = catalog.get('pstack/poteto-mode');
  const playbook = join(item.folder, 'playbooks/bug-fix.md');
  const original = read(playbook);
  const links = join(item.folder, 'more.md');
  const text = [
    'Use /teach or $teach. Call the Skill tool with "tdd".',
    'Try /skill-shelf:tdd and [guide](../teach/SKILL.md).',
    'Do you teach tdd? Leave https://example.com/teach and matt/teach alone.'
  ];
  write(links, text.join('\n'));
  item.paths.push('more.md');
  const notes = new Set();
  const originalNames = new Map([...catalog].map(([id, skill]) => [id, skill.name]));
  const prefixed = new Map(originalNames);
  for (const name of ['teach', 'tdd']) {
    prefixed.set('matt/' + name, 'matt-' + name);
    prefixed.set('pstack/' + name, 'pstack-' + name);
  }
  for (const skill of catalog.values()) rewriteReferences(skill, skill.folder, prefixed, notes);
  assert.match(read(playbook), /\*\*pstack-tdd\*\* skill/);
  assert.match(read(links), /\/pstack-teach or \$pstack-teach.*"pstack-tdd"/);
  assert.match(read(links), /\/skill-shelf:pstack-tdd.*\.\.\/pstack-teach\/SKILL.md/);
  assert.ok(read(links).includes(text[2]));
  assert.match([...notes].join('\n'), /more.md.*3.*teach/);
  assert.match(read(join(catalog.get('pstack/tdd').folder, 'SKILL.md')), /^name: pstack-tdd$/m);
  for (const skill of catalog.values()) rewriteReferences(skill, skill.folder, originalNames, notes, prefixed);
  assert.equal(read(playbook), original);
  assert.equal(read(links), text.join('\n'));
  assert.match(read(join(catalog.get('pstack/tdd').folder, 'SKILL.md')), /^name: tdd$/m);
});

test('a deleted required skill remains visible even when missing from the upstream catalog', async t => {
  const catalog = await fixture(t);
  const mode = catalog.get('pstack/poteto-mode');
  const knownNames = new Set(mode.knownNames);
  knownNames.delete('unslop');
  const item = inspect({ ...mode, knownNames }, mode.folder);
  assert.ok(item.dependencies.includes('pstack/unslop'));
});

test('TypeScript best practices require the type system principle even when it is missing upstream', async () => {
  const { checkDependencies } = await import('../shelf/references.mjs');
  const item = inspect({ source: 'pstack', repo: process.cwd() }, 'skills/typescript-best-practices');
  assert.throws(() => checkDependencies([item], new Set([item.id]), new Set()),
    /typescript-best-practices.*缺少必需项.*pstack\/principle-type-system-discipline/);
});
