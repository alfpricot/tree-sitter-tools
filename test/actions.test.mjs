// A structural check of every composite action: no YAML parser is needed for
// the small, regular subset these files use.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ACTIONS = join(ROOT, 'actions');

const names = readdirSync(ACTIONS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .toSorted();

/**
 * The keys directly under a top-level mapping such as `inputs:`.
 * @param {string} text
 * @param {string} key
 */
function childKeys(text, key) {
  const block = text.split(new RegExp(`^${key}:\\s*$`, 'm'))[1]?.split(/^\S/m)[0] ?? '';
  return [...block.matchAll(/^ {2}([A-Za-z0-9_-]+):\s*$/gm)].map((match) => match[1]);
}

test('the expected actions exist', () => {
  assert.deepEqual(names, [
    'changes',
    'install-checkers',
    'package-check',
    'prebuild-check',
    'release-check-npm',
    'release-resolve',
    'verify-result',
    'versions',
  ]);
});

for (const name of names) {
  test(`actions/${name}/action.yml is a well-formed composite action`, () => {
    const path = join(ACTIONS, name, 'action.yml');
    const text = readFileSync(path, 'utf8');
    assert(!text.includes('\t'), 'tabs are not valid YAML indentation');
    assert.match(text, /^name: \S/m);
    assert.match(text, /^description: \S/m);
    assert.match(text, /^runs:\n {2}using: composite\n {2}steps:\n/m);

    const inputs = new Set(childKeys(text, 'inputs'));
    for (const input of inputs) {
      const block = text.split(new RegExp(`^ {2}${input}:\\s*$`, 'm'))[1].split(/^ {2}\S/m)[0];
      assert.match(block, /^ {4}description: \S/m, `input ${input} has a description`);
      assert.match(
        block,
        /^ {4}required: (?:true|false)$/m,
        `input ${input} says if it is required`,
      );
    }
    for (const match of text.matchAll(/\$\{\{[^}]*\binputs\.([A-Za-z0-9_-]+)/g)) {
      assert(inputs.has(match[1]), `inputs.${match[1]} is declared`);
    }

    const ids = new Set(
      [...text.matchAll(/^ {4}- (?:.*\n {6})*?id: ([A-Za-z0-9_-]+)$/gm)].map((m) => m[1]),
    );
    const outputs = childKeys(text, 'outputs');
    for (const output of outputs) {
      const block = text.split(new RegExp(`^ {2}${output}:\\s*$`, 'm'))[1].split(/^ {2}\S/m)[0];
      assert.match(block, /^ {4}description: \S/m, `output ${output} has a description`);
      const value = block.match(
        /^ {4}value: \$\{\{ steps\.([A-Za-z0-9_-]+)\.outputs\.([A-Za-z0-9_-]+) \}\}$/m,
      );
      assert(value, `output ${output} reads a step output`);
      assert(ids.has(value[1]), `step ${value[1]} exists`);
    }

    const steps = text
      .split(/^runs:/m)[1]
      .split(/^ {4}- /m)
      .slice(1);
    assert(steps.length > 0);
    for (const step of steps.map((body) => ' '.repeat(6) + body)) {
      if (/^ {6}(?:name: .*\n {6})?(?:if: .*\n {6})?(?:id: .*\n {6})?uses: /m.test(step)) {
        assert.match(
          step,
          /uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d/,
          'actions are pinned by SHA',
        );
        continue;
      }
      assert.match(step, /^ {6}shell: bash$/m, 'every run step uses bash');
      assert.match(step, /^ {6}run: /m);
      // Inputs reach a script through env, never by expansion into its text.
      assert(!step.split(/^ {6}run: /m)[1].includes('${{'), 'no expression in a run script');
    }

    const scripts = [...text.matchAll(/"\$GITHUB_ACTION_PATH\/([^"]+)"/g)].map((m) => m[1]);
    for (const script of scripts) {
      assert(existsSync(resolve(ACTIONS, name, script)), `${script} exists`);
    }
    if (name !== 'install-checkers') assert.equal(scripts.length, 1, 'runs one script');
  });
}
