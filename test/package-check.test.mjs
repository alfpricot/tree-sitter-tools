import assert from 'node:assert/strict';
import test from 'node:test';

import { CONFIG_FILE } from '../lib/config.mjs';
import {
  checkPackage,
  commonFiles,
  crateFiles,
  npmFiles,
  runPackageCheck,
} from '../lib/package-check.mjs';
import { withTempDir, writeFiles, writeRelease } from './helpers.mjs';

const TRACKED = [
  'Cargo.toml',
  'LICENSE',
  'README.md',
  'binding.gyp',
  'bindings/node/binding.cc',
  'bindings/node/binding_test.js',
  'bindings/node/index.d.ts',
  'bindings/node/index.js',
  'bindings/rust/build.rs',
  'bindings/rust/lib.rs',
  'grammar.js',
  'package.json',
  'queries/highlights.scm',
  'queries/tags.scm',
  'src/node-types.json',
  'src/parser.c',
  'src/scanner.c',
  'src/tree_sitter/parser.h',
  'tree-sitter.json',
];
const CARGO_GENERATED = ['Cargo.toml.orig', 'Cargo.lock', '.cargo_vcs_info.json'];
const CRATE = [
  'Cargo.toml',
  'LICENSE',
  'README.md',
  'bindings/rust/build.rs',
  'bindings/rust/lib.rs',
  'grammar.js',
  'queries/highlights.scm',
  'queries/tags.scm',
  'src/node-types.json',
  'src/parser.c',
  'src/scanner.c',
  'src/tree_sitter/parser.h',
];
const NPM = TRACKED.filter((path) => !/^(?:Cargo\.toml|bindings\/rust\/)/.test(path));

test('optional sources are required only when the grammar tracks them', () => {
  const full = new Set(TRACKED);
  assert.deepEqual(commonFiles(full), [
    'LICENSE',
    'README.md',
    'src/parser.c',
    'src/scanner.c',
    'src/node-types.json',
    'src/tree_sitter/parser.h',
    'queries/highlights.scm',
    'queries/tags.scm',
  ]);
  const bare = new Set(['LICENSE', 'README.md', 'src/parser.c', 'queries/a/b.scm']);
  assert.deepEqual(commonFiles(bare), ['LICENSE', 'README.md', 'src/parser.c']);
  assert(crateFiles(full).includes('bindings/rust/lib.rs'));
  assert(npmFiles(full).includes('bindings/node/index.d.ts'));
  assert(!npmFiles(bare).includes('bindings/node/index.d.ts'));
});

test('a package must contain its required files and only tracked paths', () => {
  const tracked = new Set(TRACKED);
  assert.equal(checkPackage(NPM, { required: npmFiles(tracked), tracked }), NPM.length);
  assert.throws(
    () =>
      checkPackage(
        NPM.filter((p) => p !== 'src/scanner.c'),
        { required: npmFiles(tracked), tracked },
      ),
    /Package is missing src\/scanner\.c/,
  );
  assert.throws(
    () => checkPackage([...NPM, 'notes.txt'], { required: [], tracked }),
    /Untracked package path: notes\.txt/,
  );
  for (const path of [
    'node_modules/x/index.js',
    'target/debug/x',
    '.git/config',
    'a/.worktrees/b',
  ]) {
    assert.throws(
      () => checkPackage([path], { required: [], tracked: new Set([path]) }),
      /Forbidden package path/,
      path,
    );
  }
  assert.equal(
    checkPackage(['src\\lib.rs', 'Cargo.lock'], {
      required: ['src/lib.rs'],
      tracked: new Set(['handlers/src/lib.rs']),
      prefix: 'handlers/',
      generated: ['Cargo.lock'],
    }),
    2,
  );
});

/**
 * Fakes git, cargo, and npm for `runPackageCheck`.
 * @param {{ tracked?: string[], crates?: Record<string, string[]>, npm?: string[] }} listing
 */
function fakeRun({ tracked = TRACKED, crates = {}, npm = NPM }) {
  const calls = [];
  /** @type {(command: string, args: string[], options: any) => string} */
  const run = (command, args) => {
    calls.push([command, ...args].join(' '));
    if (command === 'git') return tracked.join('\0') + '\0';
    if (command === 'cargo') {
      const name = args[args.indexOf('-p') + 1];
      return [...(crates[name] ?? []), ...CARGO_GENERATED].join('\n') + '\n';
    }
    return JSON.stringify([{ files: npm.map((path) => ({ path })) }]);
  };
  return { run, calls };
}

test('the grammar crate name comes from Cargo.toml', () => {
  withTempDir((root) => {
    writeRelease(root, '0.1.0', { name: 'tree-sitter-sample' });
    const lines = [];
    const { run, calls } = fakeRun({ crates: { 'tree-sitter-sample': CRATE } });
    runPackageCheck({ root, run, log: (line) => lines.push(line) });
    assert(
      calls.includes('cargo package -p tree-sitter-sample --list --allow-dirty'),
      calls.join(),
    );
    assert.deepEqual(lines, [
      `Validated ${CRATE.length + CARGO_GENERATED.length} package entries (grammar).`,
      `Validated ${NPM.length} package entries (grammar).`,
    ]);
    writeFiles(root, { 'Cargo.toml': '[workspace]\nmembers = []\n' });
    assert.throws(() => runPackageCheck({ root, run, log: () => {} }), /no \[package\] name/);
  });
});

test('companion crates are checked from the config, and skipped when absent', () => {
  withTempDir((root) => {
    writeRelease(root, '0.1.0');
    writeFiles(root, {
      [CONFIG_FILE]: JSON.stringify({
        companionCrates: [
          { name: 'example-handlers', dir: 'example-handlers/', files: ['LICENSE', 'src/lib.rs'] },
        ],
      }),
    });
    const handlers = ['Cargo.toml', 'LICENSE', 'src/lib.rs'];
    const tracked = [...TRACKED, ...handlers.map((path) => `example-handlers/${path}`)];
    const crates = { 'tree-sitter-example': CRATE, 'example-handlers': handlers };

    const lines = [];
    runPackageCheck({ root, run: fakeRun({ tracked, crates }).run, log: (l) => lines.push(l) });
    assert(lines.includes('Skipped example-handlers: example-handlers/ is not in this checkout.'));

    writeFiles(root, { 'example-handlers/Cargo.toml': '[package]\nname = "example-handlers"\n' });
    lines.length = 0;
    runPackageCheck({ root, run: fakeRun({ tracked, crates }).run, log: (l) => lines.push(l) });
    assert(lines.includes('Validated 6 package entries (example-handlers/).'), lines.join('\n'));

    const missing = { ...crates, 'example-handlers': ['Cargo.toml', 'LICENSE'] };
    assert.throws(
      () =>
        runPackageCheck({ root, run: fakeRun({ tracked, crates: missing }).run, log: () => {} }),
      /Package is missing example-handlers\/src\/lib\.rs/,
    );
  });
});

test('binding tests in the npm package fail only when the config forbids them', () => {
  withTempDir((root) => {
    writeRelease(root, '0.1.0');
    const { run } = fakeRun({ crates: { 'tree-sitter-example': CRATE } });
    runPackageCheck({ root, run, log: () => {} });
    writeFiles(root, { [CONFIG_FILE]: '{"allowNpmBindingTests": false}' });
    assert.throws(
      () => runPackageCheck({ root, run, log: () => {} }),
      /must not ship the binding tests/,
    );
    const withoutTests = fakeRun({
      crates: { 'tree-sitter-example': CRATE },
      npm: NPM.filter((path) => !path.endsWith('_test.js')),
    });
    runPackageCheck({ root, run: withoutTests.run, log: () => {} });
  });
});

test('a missing required npm file fails', () => {
  withTempDir((root) => {
    writeRelease(root, '0.1.0');
    const { run } = fakeRun({
      crates: { 'tree-sitter-example': CRATE },
      npm: NPM.filter((path) => path !== 'bindings/node/index.d.ts'),
    });
    assert.throws(
      () => runPackageCheck({ root, run, log: () => {} }),
      /Package is missing bindings\/node\/index\.d\.ts/,
    );
  });
});
