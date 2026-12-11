import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  canSkipEditedBuild,
  changedPaths,
  docsOnly,
  formatPlan,
  needsPython,
  needsRustFloor,
  needsScannerFuzz,
  needsWheels,
  needsWindowsBinding,
  plan,
  runCommand,
  verifyResults,
  versionsAgree,
} from '../lib/ci-policy.mjs';
import { CONFIG_FILE, DEFAULT_JOBS, parseConfig } from '../lib/config.mjs';
import { scratchGit, withTempDir, writeFiles, writePython, writeRelease } from './helpers.mjs';

const handlers = parseConfig(
  JSON.stringify({
    buildPaths: ['example-handlers/', 'docs/generated.md'],
    pythonPaths: ['test/fixtures/sample.sql'],
  }),
);

test('Node packaging changes receive Windows binding verification before merge', () => {
  for (const path of [
    'bindings/node/index.js',
    'bindings/node/index.d.ts',
    'bindings/node/binding.cc',
    'binding.gyp',
    'package.json',
    'package-lock.json',
    'src/parser.c',
    'src/scanner.c',
    'src/tree_sitter/parser.h',
    'src/tree_sitter/alloc.h',
    '.gitattributes',
    '.nvmrc',
    '.github/workflows/verify.yml',
  ]) {
    assert(needsWindowsBinding([path]), path);
  }
  assert(!needsWindowsBinding(['README.md', 'grammar.js', 'Cargo.toml', 'bindings/rust/lib.rs']));
  assert(needsWindowsBinding(['grammar.js', 'src/parser.c']));
});

test('renames include the removed source path when classifying prose', () => {
  const files = changedPaths('base', 'head', (command, args) => {
    assert.equal(command, 'git');
    assert.deepEqual(args, [
      'diff',
      '--no-renames',
      '--relative',
      '--name-only',
      '-z',
      'base...head',
    ]);
    return 'docs/grammar.md\0grammar.js\0';
  });
  assert.deepEqual(files, ['docs/grammar.md', 'grammar.js']);
  assert(!docsOnly(files));
});

test('only explicit prose and metadata paths skip builds', () => {
  assert(docsOnly(['README.md', 'docs/RELEASING.md']));
  assert(docsOnly(['NOTICE', '.github/CODEOWNERS', '.github/dependabot.yml']));
  for (const files of [
    [],
    ['grammar.js'],
    ['README.md', 'package.json'],
    ['bindings/rust/README.md'],
    ['test/fixtures/README.md'],
    ['test/corpus/errors.txt'],
    ['.github/workflows/verify.yml'],
    ['LICENSE'],
    ['.editorconfig'],
    ['.gitattributes'],
    ['NOTICE', 'binding.gyp'],
  ]) {
    assert(!docsOnly(files), files.join(', '));
  }
});

test('a configured build path is never prose', () => {
  assert(docsOnly(['docs/generated.md']));
  assert(!docsOnly(['docs/generated.md'], handlers));
  assert(!docsOnly(['example-handlers/README.md'], handlers));
  assert(docsOnly(['docs/guide.md'], handlers));
});

test('the Rust floor build runs only for paths a crate builds from', () => {
  for (const path of [
    'grammar.js',
    'grammar/html.js',
    'src/parser.c',
    'queries/highlights.scm',
    'Cargo.toml',
    'Cargo.lock',
    'bindings/rust/lib.rs',
    '.github/workflows/verify.yml',
  ]) {
    assert(needsRustFloor([path]), path);
  }
  assert(
    !needsRustFloor(['tools/ci-policy.mjs', 'bindings/node/index.js', 'package.json', 'README.md']),
  );
});

test('configured build paths reach the Rust floor build', () => {
  assert(!needsRustFloor(['example-handlers/src/lib.rs']));
  assert(needsRustFloor(['example-handlers/src/lib.rs'], handlers));
  assert(needsRustFloor(['docs/generated.md'], handlers));
  assert(!needsRustFloor(['example-handlers-old/src/lib.rs'], handlers));
});

test('the scanner is fuzzed when it or the fuzz step changes', () => {
  assert(needsScannerFuzz(['src/scanner.c']));
  assert(needsScannerFuzz(['.github/workflows/verify.yml']));
  assert(!needsScannerFuzz(['src/parser.c', 'grammar.js']));
});

test('the Python job runs for what the package builds, ships, or tests against', () => {
  for (const path of [
    'bindings/python/tree_sitter_example/binding.c',
    'bindings/python/tests/test_binding.py',
    'pyproject.toml',
    'setup.py',
    'src/parser.c',
    'src/scanner.c',
    'queries/tags.scm',
    '.github/workflows/verify.yml',
  ]) {
    assert(needsPython([path]), path);
  }
  assert(
    !needsPython(['README.md', 'grammar.js', 'bindings/node/index.js', 'test/corpus/errors.txt']),
  );
});

test('configured Python paths reach the Python job', () => {
  assert(!needsPython(['test/fixtures/sample.sql']));
  assert(needsPython(['test/fixtures/sample.sql'], handlers));
  assert(!needsPython(['test/fixtures/other.sql'], handlers));
});

test('wheels build when the Python build changes and on every pull request into main', () => {
  for (const path of [
    'pyproject.toml',
    'setup.py',
    'bindings/python/tree_sitter_example/binding.c',
    '.github/workflows/verify.yml',
    '.github/workflows/release.yml',
  ]) {
    assert(needsWheels([path], 'dev'), path);
  }
  assert(
    !needsWheels(['src/parser.c', 'bindings/python/tests/test_binding.py', 'README.md'], 'dev'),
  );
  assert(needsWheels(['src/parser.c'], 'main'));
});

test('canSkipEditedBuild only skips a title/body edit whose prior run already verified this head SHA', () => {
  assert(canSkipEditedBuild({ action: 'edited', changes: {} }, true));
  assert(
    !canSkipEditedBuild({ action: 'edited', changes: {} }, false),
    'must not skip when the prior run for this SHA did not succeed or does not exist',
  );
  assert(
    !canSkipEditedBuild({ action: 'edited', changes: { base: { ref: { from: 'main' } } } }, true),
    'a base-branch retarget always needs a full run',
  );
  assert(
    !canSkipEditedBuild({ action: 'synchronize', changes: {} }, true),
    'only an edited action is eligible at all',
  );
});

const pullRequest = (action, eventChanges = {}, base = 'dev') => ({
  action,
  changes: eventChanges,
  pull_request: { base: { sha: 'base', ref: base }, head: { sha: 'head' } },
});
const files =
  (...paths) =>
  () =>
    paths;
const prose = files('README.md');
const grammar = files('grammar.js');
const parser = files('grammar.js', 'src/parser.c');
const scanner = files('src/scanner.c');
const wheel = files('setup.py');
const crate = files('Cargo.toml');

test('without Python the plan has no Python outputs', () => {
  assert.deepEqual(plan({ eventName: 'push', event: {}, ref: 'refs/heads/dev' }, prose), {
    build: true,
    rust: true,
    scanner: false,
    windows: false,
  });
  assert.deepEqual(plan({ eventName: 'push', event: {}, ref: 'refs/heads/main' }, prose), {
    build: true,
    rust: true,
    scanner: false,
    windows: true,
  });
  assert.deepEqual(plan({ eventName: 'workflow_dispatch', event: {} }, prose), {
    build: true,
    rust: true,
    scanner: false,
    windows: true,
  });
  assert.deepEqual(plan({ eventName: 'pull_request', event: pullRequest('opened') }, prose), {
    build: false,
    rust: false,
    scanner: false,
    windows: false,
  });
  assert.deepEqual(plan({ eventName: 'pull_request', event: pullRequest('opened') }, parser), {
    build: true,
    rust: true,
    scanner: false,
    windows: true,
  });
  assert.deepEqual(plan({ eventName: 'pull_request', event: pullRequest('opened') }, scanner), {
    build: true,
    rust: true,
    scanner: true,
    windows: true,
  });
  assert.deepEqual(
    plan({ eventName: 'pull_request', event: pullRequest('edited'), priorVerified: true }, grammar),
    { build: false, rust: false, scanner: false, windows: false },
  );
  assert.deepEqual(
    plan({ eventName: 'pull_request', event: pullRequest('edited'), priorVerified: false }, crate),
    { build: true, rust: true, scanner: false, windows: false },
  );
});

test('a change of base branch runs the whole matrix', () => {
  assert.deepEqual(
    plan(
      {
        eventName: 'pull_request',
        event: pullRequest('edited', { base: { ref: { from: 'main' } } }),
        priorVerified: true,
      },
      prose,
    ),
    { build: true, rust: true, scanner: false, windows: true },
  );
  assert.deepEqual(
    plan(
      {
        eventName: 'pull_request',
        event: pullRequest('edited', { base: {} }),
        priorVerified: true,
      },
      scanner,
    ),
    { build: true, rust: true, scanner: true, windows: true },
  );
});

const python = { python: true, wheels: true };
const everything = {
  build: true,
  rust: true,
  scanner: false,
  windows: false,
  python: true,
  wheels: false,
};
const nothing = {
  build: false,
  rust: false,
  scanner: false,
  windows: false,
  python: false,
  wheels: false,
};

test('the plan narrows pull requests only', () => {
  assert.deepEqual(plan({ eventName: 'push', event: {}, ...python }, prose), everything);
  assert.deepEqual(plan({ eventName: 'workflow_dispatch', event: {}, ...python }, prose), {
    ...everything,
    windows: true,
  });
  assert.deepEqual(
    plan(
      {
        eventName: 'pull_request',
        event: pullRequest('edited', { base: {} }),
        priorVerified: true,
        ...python,
      },
      prose,
    ),
    { ...everything, windows: true },
  );
  assert.deepEqual(
    plan(
      {
        eventName: 'pull_request',
        event: pullRequest('edited', { base: {} }, 'main'),
        priorVerified: true,
        ...python,
      },
      prose,
    ),
    { ...everything, windows: true, wheels: true },
  );
  assert.deepEqual(
    plan({ eventName: 'pull_request', event: pullRequest('opened'), ...python }, prose),
    nothing,
  );
  assert.deepEqual(
    plan({ eventName: 'pull_request', event: pullRequest('opened', {}, 'main'), ...python }, prose),
    nothing,
  );
  assert.deepEqual(
    plan({ eventName: 'pull_request', event: pullRequest('opened'), ...python }, grammar),
    { ...nothing, build: true, rust: true },
  );
  assert.deepEqual(
    plan({ eventName: 'pull_request', event: pullRequest('opened'), ...python }, parser),
    { ...nothing, build: true, rust: true, windows: true, python: true },
  );
  assert.deepEqual(
    plan({ eventName: 'pull_request', event: pullRequest('opened'), ...python }, wheel),
    { ...nothing, build: true, python: true, wheels: true },
  );
  assert.deepEqual(
    plan(
      { eventName: 'pull_request', event: pullRequest('opened', {}, 'main'), ...python },
      parser,
    ),
    { ...nothing, build: true, rust: true, windows: true, python: true, wheels: true },
  );
  assert.deepEqual(
    plan({ eventName: 'pull_request', event: pullRequest('edited'), ...python }, grammar),
    { ...nothing, build: true, rust: true },
  );
  assert.deepEqual(
    plan(
      { eventName: 'pull_request', event: pullRequest('edited'), priorVerified: true, ...python },
      grammar,
    ),
    nothing,
  );
});

test('a grammar with Python but no cibuildwheel table never plans wheels', () => {
  const noWheels = { python: true, wheels: false };
  assert.deepEqual(plan({ eventName: 'push', event: {}, ...noWheels }, prose), everything);
  assert.deepEqual(
    plan(
      { eventName: 'pull_request', event: pullRequest('opened', {}, 'main'), ...noWheels },
      wheel,
    ),
    { ...nothing, build: true, python: true },
  );
  assert.deepEqual(
    plan(
      {
        eventName: 'pull_request',
        event: pullRequest('edited', { base: {} }, 'main'),
        ...noWheels,
      },
      prose,
    ),
    { ...everything, windows: true },
  );
  // wheels without python is ignored too
  assert.deepEqual(
    plan(
      { eventName: 'pull_request', event: pullRequest('opened', {}, 'main'), wheels: true },
      wheel,
    ),
    { build: true, rust: false, scanner: false, windows: false },
  );
});

test('configured paths reach the plan', () => {
  const input = { eventName: 'pull_request', event: pullRequest('opened'), python: true };
  assert.deepEqual(plan({ ...input, config: handlers }, files('example-handlers/src/lib.rs')), {
    ...nothing,
    build: true,
    rust: true,
  });
  assert.deepEqual(plan({ ...input, config: handlers }, files('test/fixtures/sample.sql')), {
    ...nothing,
    build: true,
    python: true,
  });
  assert.deepEqual(plan(input, files('test/fixtures/sample.sql')), { ...nothing, build: true });
});

test('plan outputs are written one per line in a fixed order', () => {
  assert.equal(
    formatPlan(everything),
    'build=true\nrust=true\nscanner=false\nwindows=false\npython=true\nwheels=false\n',
  );
});

/**
 * Job results the way the aggregate job sees them, with every planned skip.
 * @param {Record<string, string>} outputs
 * @param {string} eventName
 * @param {string[]} jobs
 * @param {Record<string, string>} [map]
 */
function results(outputs, eventName, jobs, map = DEFAULT_JOBS) {
  return Object.fromEntries(
    ['changes', ...jobs, 'pr-title'].map((job) => {
      const output = map[job];
      const skipped =
        (job === 'pr-title' && eventName !== 'pull_request') ||
        (output !== undefined &&
          (outputs.build === 'false' ||
            (['scanner', 'wheels'].includes(output)
              ? outputs[output] !== 'true'
              : outputs[output] === 'false')));
      return [
        job,
        {
          result: skipped ? 'skipped' : 'success',
          ...(job === 'changes' ? { outputs } : {}),
        },
      ];
    }),
  );
}

/** Every planned result passes, and any other result for any job fails. */
function assertOnlyPlannedSkips(valid, eventName, jobs) {
  verifyResults(valid, eventName, false, jobs);
  assert.throws(() => verifyResults(valid, eventName, true, jobs), /Draft pull requests/);
  for (const job of Object.keys(valid)) {
    for (const result of ['success', 'failure', 'cancelled', 'skipped']) {
      if (valid[job].result === result) continue;
      assert.throws(
        () => verifyResults({ ...valid, [job]: { ...valid[job], result } }, eventName, false, jobs),
        new RegExp(`${job} must finish as`),
      );
    }
  }
}

test('aggregate accepts only deliberate skips for a grammar without Python', () => {
  const jobs = ['verify', 'msrv', 'node-binding', 'secret-scanning'];
  for (const eventName of ['pull_request', 'push', 'workflow_dispatch']) {
    for (const [build, rust] of [
      ['true', 'true'],
      ['true', 'false'],
      ['false', 'false'],
    ]) {
      assertOnlyPlannedSkips(results({ build, rust }, eventName, jobs), eventName, DEFAULT_JOBS);
    }
  }
});

test('aggregate accepts only deliberate skips for a grammar with Python', () => {
  const jobs = ['verify', 'msrv', 'node-binding', 'python-binding', 'python-wheels'];
  for (const eventName of ['pull_request', 'push', 'workflow_dispatch']) {
    for (const [build, rust, pythonOut, wheels] of [
      ['true', 'true', 'true', 'true'],
      ['true', 'true', 'true', 'false'],
      ['true', 'true', 'false', 'false'],
      ['true', 'false', 'true', 'false'],
      ['false', 'false', 'false', 'false'],
    ]) {
      const outputs = { build, rust, python: pythonOut, wheels };
      assertOnlyPlannedSkips(results(outputs, eventName, jobs), eventName, DEFAULT_JOBS);
    }
  }
});

test('a configured job follows the output it is mapped to', () => {
  const map = {
    ...DEFAULT_JOBS,
    'consumer-pin': 'rust',
    fuzz: 'scanner',
    'windows-addon': 'windows',
  };
  const jobs = ['verify', 'consumer-pin', 'fuzz', 'windows-addon'];
  for (const [build, rust, scannerOut, windows] of [
    ['true', 'true', 'true', 'true'],
    ['true', 'false', 'false', 'false'],
    ['false', 'false', 'false', 'false'],
  ]) {
    const outputs = { build, rust, scanner: scannerOut, windows };
    assertOnlyPlannedSkips(results(outputs, 'pull_request', jobs, map), 'pull_request', map);
  }
  // Without the mapping, consumer-pin must succeed even when rust is false.
  const unmapped = results({ build: 'true', rust: 'false' }, 'pull_request', ['consumer-pin'], {});
  verifyResults(unmapped, 'pull_request', false, DEFAULT_JOBS);
  assert.throws(
    () =>
      verifyResults(
        { ...unmapped, 'consumer-pin': { result: 'skipped' } },
        'pull_request',
        false,
        DEFAULT_JOBS,
      ),
    /consumer-pin must finish as success/,
  );
});

test('a mapped job absent from needs is ignored', () => {
  const needs = results({ build: 'true', rust: 'true' }, 'push', ['verify']);
  assert.equal(needs.msrv, undefined);
  verifyResults(needs, 'push', false, DEFAULT_JOBS);
});

test('a failed changes job cannot pass the aggregate', () => {
  const needs = results({ build: 'true' }, 'pull_request', ['verify']);
  needs.changes = { result: 'failure', outputs: {} };
  needs.verify = { result: 'skipped' };
  assert.throws(() => verifyResults(needs, 'pull_request'), /changes must finish as success/);
});

test('versionsAgree is the release check', () => {
  assert.equal(
    versionsAgree(
      '[workspace.package]\nversion = "9.9.9"\n\n[package]\nversion = "0.1.1"\n',
      '{"version":"0.1.1"}',
      '{"metadata":{"version":"0.1.1"}}',
      '[tool.other]\nversion = "9.9.9"\n\n[project]\nversion = "0.1.1"\n',
    ),
    '0.1.1',
  );
  assert.throws(
    () =>
      versionsAgree(
        '[workspace.package]\nversion = "0.1.1"\n',
        '{"version":"0.1.1"}',
        '{"metadata":{"version":"0.1.1"}}',
      ),
    /no \[package\] version/,
  );
});

/**
 * Runs `changes` in `root` and returns its outputs.
 * @param {string} root
 * @param {NodeJS.ProcessEnv} env
 * @param {object} event
 */
function changes(root, env, event) {
  const eventPath = join(root, '.event.json');
  const output = join(root, '.output');
  writeFileSync(eventPath, JSON.stringify(event));
  writeFileSync(output, '');
  try {
    runCommand('changes', { ...env, GITHUB_EVENT_PATH: eventPath, GITHUB_OUTPUT: output }, root);
    return readFileSync(output, 'utf8');
  } finally {
    writeFileSync(eventPath, '');
  }
}

test('the changes command reports paths relative to a grammar in a subdirectory', () => {
  withTempDir((root) => {
    const grammarRoot = join(root, 'grammar');
    const { commit } = scratchGit(root);
    writeFiles(root, { '.gitignore': '.event.json\n.output\n' });
    writeRelease(grammarRoot, '0.1.0');
    const base = commit('initial');
    writeFiles(grammarRoot, { 'src/scanner.c': '' });
    const code = commit('scanner');
    const event = {
      action: 'synchronize',
      pull_request: { base: { sha: base, ref: 'dev' }, head: { sha: code } },
    };
    assert.equal(
      changes(grammarRoot, { GITHUB_EVENT_NAME: 'pull_request' }, event),
      'build=true\nrust=true\nscanner=true\nwindows=true\n',
    );
  });
});

test('the changes command diffs the pull request in the grammar root', () => {
  withTempDir((root) => {
    const { commit } = scratchGit(root);
    writeFiles(root, { '.gitignore': '.event.json\n.output\n' });
    writeRelease(root, '0.1.0');
    const base = commit('initial');
    writeFiles(root, { 'docs/guide.md': '# Guide\n' });
    const docs = commit('docs');
    writeFiles(root, { 'src/scanner.c': '' });
    const code = commit('scanner');
    const pr = (head, baseRef = 'dev') => ({
      action: 'synchronize',
      pull_request: { base: { sha: base, ref: baseRef }, head: { sha: head } },
    });
    const env = { GITHUB_EVENT_NAME: 'pull_request' };
    assert.equal(
      changes(root, env, pr(docs)),
      'build=false\nrust=false\nscanner=false\nwindows=false\n',
    );
    assert.equal(
      changes(root, env, pr(code)),
      'build=true\nrust=true\nscanner=true\nwindows=true\n',
    );
    assert.equal(
      changes(root, { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main' }, {}),
      'build=true\nrust=true\nscanner=false\nwindows=true\n',
    );

    writePython(root, '0.1.0', true);
    writeFiles(root, { [CONFIG_FILE]: '{"buildPaths": ["docs/guide.md"]}' });
    assert.equal(
      changes(root, env, pr(docs, 'main')),
      'build=true\nrust=true\nscanner=false\nwindows=false\npython=false\nwheels=true\n',
    );
    assert.equal(
      changes(root, { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/dev' }, {}),
      'build=true\nrust=true\nscanner=false\nwindows=false\npython=true\nwheels=false\n',
    );
  });
});

test('the verify command reads the jobs map from the config file', () => {
  withTempDir((root) => {
    const needs = {
      changes: { result: 'success', outputs: { build: 'true', rust: 'false' } },
      'consumer-pin': { result: 'skipped' },
    };
    const env = { GITHUB_EVENT_NAME: 'push', JOB_RESULTS: JSON.stringify(needs) };
    assert.throws(() => runCommand('verify', env, root), /consumer-pin must finish as success/);
    writeFiles(root, { [CONFIG_FILE]: '{"jobs": {"consumer-pin": "rust"}}' });
    runCommand('verify', env, root);
    assert.throws(
      () => runCommand('verify', { ...env, IS_DRAFT: 'true' }, root),
      /Draft pull requests/,
    );
  });
});

test('the versions command checks the grammar root, with pyproject.toml when present', () => {
  withTempDir((root) => {
    writeRelease(root, '0.2.0');
    runCommand('versions', {}, root);
    writePython(root, '0.1.0');
    assert.throws(() => runCommand('versions', {}, root), /pyproject\.toml/);
  });
});

test('an unknown command fails instead of passing without doing anything', () => {
  assert.throws(() => runCommand('handlers-changelog', {}), /unknown command "handlers-changelog"/);
  assert.throws(() => runCommand(undefined, {}), /unknown command/);
});
