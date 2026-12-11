import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { withTempDir, writeRelease } from './helpers.mjs';

const script = (name) => fileURLToPath(new URL(`../scripts/${name}.mjs`, import.meta.url));

/**
 * Runs a script the way an action does: with the grammar root as the working directory.
 * @param {string} root
 * @param {string} name
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} [env]
 */
function run(root, name, args, env = {}) {
  return spawnSync(process.execPath, [script(name), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...env },
  });
}

test('the scripts run against the working directory', () => {
  withTempDir((root) => {
    writeRelease(root, '1.2.3');
    for (const name of ['ci-policy', 'release-policy']) {
      const result = run(root, name, ['versions']);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'Every version file matches Cargo.toml version 1.2.3\n');
    }
    writeRelease(root, '1.2.3', { npm: '1.2.2' });
    const failed = run(root, 'ci-policy', ['versions']);
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /package\.json version "1\.2\.2"/);
  });
});

test('the changes script writes its outputs to GITHUB_OUTPUT', () => {
  withTempDir((root) => {
    const event = join(root, 'event.json');
    const output = join(root, 'output');
    writeFileSync(event, '{}');
    writeFileSync(output, '');
    const result = run(root, 'ci-policy', ['changes'], {
      GITHUB_EVENT_NAME: 'push',
      GITHUB_EVENT_PATH: event,
      GITHUB_OUTPUT: output,
      GITHUB_REF: 'refs/heads/main',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      readFileSync(output, 'utf8'),
      'build=true\nrust=true\nscanner=false\nwindows=true\n',
    );
  });
});

test('an unknown or missing command exits with an error', () => {
  withTempDir((root) => {
    for (const name of ['ci-policy', 'release-policy']) {
      for (const args of [['nothing'], []]) {
        const result = run(root, name, args);
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /unknown command/);
      }
    }
  });
});
