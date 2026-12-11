import assert from 'node:assert/strict';
import test from 'node:test';

import { missingPrebuilds, runPrebuildCheck } from '../lib/prebuild-check.mjs';

const pack = (...paths) => JSON.stringify([{ files: paths.map((path) => ({ path })) }]);
const linux = 'prebuilds/linux-x64/tree-sitter-example.node';
const windows = 'prebuilds/win32-x64/tree-sitter-example.node';

test('a tarball with both addons is complete', () => {
  assert.deepEqual(missingPrebuilds(pack('package.json', linux, windows)), []);
});

test('each platform without an addon file is reported', () => {
  assert.deepEqual(missingPrebuilds(pack(linux)), ['win32-x64']);
  assert.deepEqual(missingPrebuilds(pack('prebuilds/linux-x64/README.md', windows)), ['linux-x64']);
  assert.deepEqual(missingPrebuilds(pack('package.json')), ['linux-x64', 'win32-x64']);
});

test('the keyed output of newer npm releases is read too', () => {
  const keyed = JSON.stringify({ pkg: { files: [{ path: linux }, { path: windows }] } });
  assert.deepEqual(missingPrebuilds(keyed), []);
});

test('Windows path separators are read as "/"', () => {
  assert.deepEqual(missingPrebuilds(pack(linux, windows.replaceAll('/', '\\'))), []);
});

test('more than one package fails', () => {
  assert.throws(() => missingPrebuilds('[{"files":[]},{"files":[]}]'), /Expected one npm package/);
});

test('the check packs the given directory and fails on a missing addon', () => {
  const calls = [];
  const lines = [];
  const run = (command, args, options) => {
    calls.push({ command, args, cwd: options.cwd });
    return pack(linux, windows);
  };
  runPrebuildCheck({ root: '/grammar', run, log: (line) => lines.push(line) });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cwd, '/grammar');
  assert.deepEqual(lines, ['The npm tarball has prebuilt addons for linux-x64 and win32-x64']);
  assert.throws(
    () => runPrebuildCheck({ root: '/grammar', run: () => pack(linux), log: () => {} }),
    /no prebuilt addon for win32-x64/,
  );
});
