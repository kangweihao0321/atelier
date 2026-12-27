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

test('prose, examples and metadata stay intact and do not create dependencies', async t => {
  const { rewriteReferences } = await import('../shelf/references.mjs');
  const sample = (await fixture(t)).get('pstack/sample');
  const file = join(sample.folder, 'SKILL.md');
  const body = [
    '---', 'name: sample', 'metadata: "teach" and /teach', '---',
    'The word "teach" and the labels **tdd** and `tdd` are ambiguous.',
    'Example: `printf "/teach"` and [external](https://example.com/../tdd/SKILL.md).',
    'Do not use /matt:tdd or $other:teach.',
    '```sh', 'echo /teach', 'name: sample', '[demo](../tdd/SKILL.md)', '```',
    '~~~md', 'Use **tdd** or $teach.', '~~~',
    '    /teach', 'name: sample',
    'Shell examples: `/bin/echo /tdd` and `$HOME/bin/echo /teach`.'
  ].join('\r\n');
  write(file, body);
  write(join(sample.folder, 'agents/openai.yaml'), 'display_name: "teach"\n');
  const item = inspect(sample, sample.folder);
  assert.deepEqual(item.dependencies, []);
  assert.deepEqual(item.optional, []);
  const notes = new Set();
  const names = new Map([['pstack/teach', 'pstack-teach'], ['pstack/tdd', 'pstack-tdd'],
    ['pstack/sample', 'pstack-sample']]);
  rewriteReferences(item, sample.folder, names, notes);
  assert.equal(read(file), body.replace('name: sample', 'name: pstack-sample'));
  assert.equal(read(join(sample.folder, 'agents/openai.yaml')), 'display_name: "teach"\n');
  assert.match([...notes].join('\n'), /sample\/SKILL.md 第 5 行 · teach/);
  assert.doesNotMatch([...notes].join('\n'), /第 (?:6|7|9|11|14|16) 行/);
});

test('real commands, links and explicit skill calls share locations and round-trip after examples', async t => {
  const { rewriteReferences } = await import('../shelf/references.mjs');
  const sample = (await fixture(t)).get('pstack/sample');
  const file = join(sample.folder, 'SKILL.md');
  const text = [
    '---', 'name: sample', '---', '```md', '[demo](../tdd/SKILL.md)', '```',
    'Run `/pstack:teach` or $skill-shelf:teach. Use the **tdd** skill.',
    'See [test](../tdd/SKILL.md).',
    'Try `/poteto-mode reproduce first, then /tdd it.`'
  ].join('\n');
  write(file, text);
  const item = inspect(sample, sample.folder);
  assert.deepEqual(item.dependencies, ['pstack/tdd']);
  assert.deepEqual(item.optional, ['pstack/teach', 'pstack/poteto-mode']);
  assert.equal(item.references.get('pstack/teach'), 'SKILL.md#7');
  assert.equal(item.references.get('pstack/tdd'), 'SKILL.md#7');
  const names = new Map([['pstack/teach', 'pstack-teach'], ['pstack/tdd', 'pstack-tdd']]);
  rewriteReferences(item, sample.folder, names, new Set());
  assert.match(read(file), /\x60\/pstack:pstack-teach\x60 or \$skill-shelf:pstack-teach.*\*\*pstack-tdd\*\*/);
  assert.ok(read(file).includes('[test](../pstack-tdd/SKILL.md)'));
  assert.ok(read(file).includes('[demo](../tdd/SKILL.md)'));
  assert.ok(read(file).includes('then /pstack-tdd it.'));
  rewriteReferences(item, sample.folder, new Map(), new Set(), names);
  assert.equal(read(file), text);
});

test('explicit skill lists preserve calls without treating quoted prose as commands', async t => {
  const { rewriteReferences } = await import('../shelf/references.mjs');
  const sample = (await fixture(t)).get('pstack/sample');
  const file = join(sample.folder, 'SKILL.md');
  const text = [
    '---', 'name: sample', '---',
    'Call the Skill tool twice, for "tdd" and "teach".',
    'Companion to `how` and `why`.',
    'The **principle-test-behavior-not-implementation** applies.',
    'Ask "why" again.'
  ].join('\n');
  write(file, text);
  const item = inspect(sample, sample.folder);
  assert.deepEqual(item.optional, ['pstack/tdd', 'pstack/teach', 'pstack/how', 'pstack/why',
    'pstack/principle-test-behavior-not-implementation']);
  const names = new Map([['pstack/tdd', 'pstack-tdd'], ['pstack/teach', 'pstack-teach'],
    ['pstack/why', 'pstack-why']]);
  rewriteReferences(item, sample.folder, names, new Set());
  assert.ok(read(file).includes('for "pstack-tdd" and "pstack-teach".'));
  assert.ok(read(file).includes('and `pstack-why`.'));
  assert.ok(read(file).endsWith('Ask "why" again.'));
});

test('commands in descriptions and agent prompts remain callable after a rename', async t => {
  const { rewriteReferences } = await import('../shelf/references.mjs');
  const sample = (await fixture(t)).get('pstack/sample');
  const file = join(sample.folder, 'SKILL.md');
  const prompt = join(sample.folder, 'agents/openai.yaml');
  write(file, '---\nname: sample\ndescription: "Implement the result of /tdd."\n---\n');
  write(prompt, 'interface:\n  display_name: "teach"\n  default_prompt: "Run $teach."\n');
  const item = inspect(sample, sample.folder);
  assert.deepEqual(new Set(item.optional), new Set(['pstack/tdd', 'pstack/teach']));
  const names = new Map([['pstack/tdd', 'pstack-tdd'], ['pstack/teach', 'pstack-teach']]);
  rewriteReferences(item, sample.folder, names, new Set());
  assert.match(read(file), /result of \/pstack-tdd\./);
  assert.equal(read(prompt), 'interface:\n  display_name: "teach"\n  default_prompt: "Run $pstack-teach."\n');
  write(file, '---\nname: sample\ndescription: >-\n  Run /tdd now.\nmetadata:\n  label: "/tdd"\n---\n');
  write(prompt, 'interface:\n  default_prompt: |\n    Run $teach now.\n  display_name: "$teach"\n');
  const multiline = inspect(sample, sample.folder);
  assert.equal(multiline.references.get('pstack/tdd'), 'SKILL.md#4');
  assert.equal(multiline.references.get('pstack/teach'), 'agents/openai.yaml#3');
  rewriteReferences(multiline, sample.folder, names, new Set());
  assert.ok(read(file).includes('Run /pstack-tdd now.\nmetadata:\n  label: "/tdd"'));
  assert.ok(read(prompt).includes('Run $pstack-teach now.\n  display_name: "$teach"'));
});

test('nested links keep their target and fragment after a collision, removal and restore', async t => {
  const { rewriteReferences } = await import('../shelf/references.mjs');
  const sample = (await fixture(t)).get('pstack/sample');
  const file = join(sample.folder, 'docs/guide.md');
  const text = [
    '[guide](../../tdd/SKILL.md#red)',
    '[more](../../tdd/SKILL.md)',
    'Read `../../tdd/SKILL.md#red`.',
    '[local](../tdd/SKILL.md) and [external](../../../tdd/SKILL.md)'
  ].join('\n');
  write(file, text);
  const item = inspect(sample, sample.folder);
  assert.equal(item.references.get('pstack/tdd'), 'docs/guide.md#1');
  const both = new Map([['pstack/tdd', 'pstack-tdd'], ['matt/tdd', 'matt-tdd']]);
  rewriteReferences(item, sample.folder, both, new Set());
  const renamed = [
    '[guide](../../pstack-tdd/SKILL.md#red)',
    '[more](../../pstack-tdd/SKILL.md)',
    'Read `../../pstack-tdd/SKILL.md#red`.',
    '[local](../tdd/SKILL.md) and [external](../../../tdd/SKILL.md)'
  ].join('\n');
  assert.equal(read(file), renamed);
  const retained = { ...item, record: {} };
  const matt = new Map([['matt/tdd', 'tdd']]);
  rewriteReferences(retained, sample.folder, matt, new Set(), both);
  assert.match(read(file), /未收录 pstack\/tdd/);
  assert.doesNotMatch(read(file), /\[(guide|more)\]\(/);
  assert.ok(read(file).endsWith('[local](../tdd/SKILL.md) and [external](../../../tdd/SKILL.md)'));
  rewriteReferences(retained, sample.folder, both, new Set(), matt);
  assert.equal(read(file), renamed);
  rewriteReferences(retained, sample.folder, new Map([['pstack/tdd', 'tdd']]), new Set(), both);
  assert.equal(read(file), text);
});

test('nested list commands stay callable without changing quoted fences or indented examples', async t => {
  const { rewriteReferences } = await import('../shelf/references.mjs');
  const sample = (await fixture(t)).get('pstack/sample');
  const file = join(sample.folder, 'SKILL.md');
  const text = [
    '---', 'name: sample', '---',
    '- Parent', '  - Child', '    - Run /tdd', '',
    'Outside the list', '', '    echo /teach', '    - Run /teach', '',
    '> ```sh', '> echo /teach', '> ```',
    '> > ~~~md', '> > [test](../teach/SKILL.md)', '> > ~~~',
    '```md', '> ```', 'echo /teach', '```',
    '> ~~~sh', '> echo /teach',
    'Run /why'
  ].join('\n');
  write(file, text);
  const item = inspect(sample, sample.folder);
  assert.deepEqual(item.dependencies, []);
  assert.deepEqual(item.optional, ['pstack/tdd', 'pstack/why']);
  const names = new Map([['pstack/teach', 'pstack-teach'], ['pstack/tdd', 'pstack-tdd'], ['pstack/why', 'pstack-why']]);
  rewriteReferences(item, sample.folder, names, new Set());
  assert.equal(read(file), text.replace('/tdd', '/pstack-tdd').replace('/why', '/pstack-why'));
});
