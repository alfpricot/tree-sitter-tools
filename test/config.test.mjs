import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CONFIG_FILE,
  DEFAULT_CONFIG,
  DEFAULT_JOBS,
  grammarFacts,
  loadConfig,
  matchesPath,
  parseConfig,
} from '../lib/config.mjs';
import { withTempDir, writeFiles, writePython, writeRelease } from './helpers.mjs';

test('a grammar without a config file gets the defaults', () => {
  withTempDir((root) => {
    assert.deepEqual(loadConfig(root), {
      buildPaths: [],
      pythonPaths: [],
      companionCrates: [],
      jobs: { ...DEFAULT_JOBS },
      allowNpmBindingTests: true,
    });
    assert.deepEqual(loadConfig(root), DEFAULT_CONFIG);
  });
});

test('every key is read from the config file', () => {
  withTempDir((root) => {
    writeFiles(root, {
      [CONFIG_FILE]: JSON.stringify({
        buildPaths: ['example-handlers/'],
        pythonPaths: ['test/fixtures/sample.sql'],
        companionCrates: [
          {
            name: 'example-handlers',
            dir: 'example-handlers/',
            files: ['LICENSE', 'README.md', 'src/lib.rs'],
          },
        ],
        jobs: { 'consumer-pin': 'rust', msrv: 'build' },
        allowNpmBindingTests: false,
      }),
    });
    assert.deepEqual(loadConfig(root), {
      buildPaths: ['example-handlers/'],
      pythonPaths: ['test/fixtures/sample.sql'],
      companionCrates: [
        {
          name: 'example-handlers',
          dir: 'example-handlers/',
          files: ['LICENSE', 'README.md', 'src/lib.rs'],
        },
      ],
      jobs: { ...DEFAULT_JOBS, 'consumer-pin': 'rust', msrv: 'build' },
      allowNpmBindingTests: false,
    });
  });
});

test('an invalid config file fails with a message naming the problem', () => {
  /** @type {[string, RegExp][]} */
  const cases = [
    ['{', /not valid JSON/],
    ['[]', /must contain a JSON object/],
    ['null', /must contain a JSON object/],
    ['{"buildPath": []}', /unknown key "buildPath"/],
    ['{"buildPaths": "src/"}', /"buildPaths" must be an array/],
    ['{"buildPaths": [""]}', /must be a non-empty string/],
    ['{"buildPaths": [1]}', /must be a non-empty string/],
    ['{"pythonPaths": ["/abs/path"]}', /relative to the grammar root/],
    ['{"pythonPaths": ["../outside"]}', /relative to the grammar root/],
    ['{"buildPaths": ["./handlers/"]}', /relative to the grammar root/],
    ['{"pythonPaths": ["test/./fixture.sql"]}', /relative to the grammar root/],
    ['{"pythonPaths": ["windows\\\\path"]}', /relative to the grammar root/],
    ['{"companionCrates": {}}', /"companionCrates" must be an array/],
    ['{"companionCrates": ["x"]}', /must be an object/],
    [
      '{"companionCrates": [{"name": "x", "dir": "x/", "files": ["a"], "path": "x"}]}',
      /unknown key "path"/,
    ],
    ['{"companionCrates": [{"dir": "x/", "files": ["a"]}]}', /\.name must be a crate name/],
    ['{"companionCrates": [{"name": "x y", "dir": "x/", "files": ["a"]}]}', /crate name/],
    ['{"companionCrates": [{"name": "x", "dir": "x", "files": ["a"]}]}', /must end with "\/"/],
    ['{"companionCrates": [{"name": "x", "files": ["a"]}]}', /\.dir must be a non-empty string/],
    [
      '{"companionCrates": [{"name": "x", "dir": "x/", "files": []}]}',
      /\.files must be a non-empty/,
    ],
    ['{"companionCrates": [{"name": "x", "dir": "x/", "files": [3]}]}', /files\[0\] must be/],
    ['{"jobs": []}', /"jobs" must be an object/],
    ['{"jobs": {"consumer-pin": "crate"}}', /"jobs"."consumer-pin" must be one of build/],
    ['{"jobs": {"consumer-pin": true}}', /must be one of/],
    ['{"jobs": {"changes": "build"}}', /cannot map "changes"/],
    ['{"jobs": {"pr-title": "build"}}', /cannot map "pr-title"/],
    ['{"allowNpmBindingTests": "no"}', /must be true or false/],
  ];
  for (const [text, message] of cases) {
    assert.throws(() => parseConfig(text), message, text);
  }
});

test('a config error names the file it came from', () => {
  withTempDir((root) => {
    writeFiles(root, { [CONFIG_FILE]: '{"jobz": {}}' });
    assert.throws(
      () => loadConfig(root),
      (error) => {
        assert(error instanceof Error);
        assert(error.message.startsWith(`${root}/${CONFIG_FILE}: `), error.message);
        assert.match(error.message, /unknown key "jobz"/);
        return true;
      },
    );
  });
});

test('the crate name comes from the [package] table only', () => {
  withTempDir((root) => {
    writeFiles(root, {
      'Cargo.toml':
        '[workspace]\nmembers = ["example-handlers"]\n\n[workspace.package]\nname = "wrong"\n\n[package]\nname = "tree-sitter-example"\nversion = "0.1.0"\n\n[dependencies]\nname = "also-wrong"\n',
    });
    assert.equal(grammarFacts(root).crate, 'tree-sitter-example');
  });
});

test('Python is on with a pyproject.toml, and wheels with a cibuildwheel table', () => {
  withTempDir((root) => {
    writeRelease(root, '0.1.0');
    assert.deepEqual(grammarFacts(root), {
      crate: 'tree-sitter-example',
      python: false,
      wheels: false,
    });
    writePython(root, '0.1.0');
    assert.deepEqual(grammarFacts(root), {
      crate: 'tree-sitter-example',
      python: true,
      wheels: false,
    });
    writePython(root, '0.1.0', true);
    assert.deepEqual(grammarFacts(root), {
      crate: 'tree-sitter-example',
      python: true,
      wheels: true,
    });
  });
});

test('a config path entry matches itself, or everything under it when it ends in "/"', () => {
  assert(matchesPath('test/fixtures/sample.sql', ['test/fixtures/sample.sql']));
  assert(!matchesPath('test/fixtures/sample.sql.bak', ['test/fixtures/sample.sql']));
  assert(matchesPath('example-handlers/src/lib.rs', ['example-handlers/']));
  assert(!matchesPath('example-handlers-old/src/lib.rs', ['example-handlers/']));
  assert(!matchesPath('example-handlers', ['example-handlers/']));
  assert(!matchesPath('anything', []));
});
