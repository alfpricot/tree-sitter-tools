import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  canAttest,
  cargoVersion,
  checkVersions,
  prepareNpm,
  publishesPython,
  pyprojectVersion,
  releaseVersion,
  resolveRelease,
  runCommand,
  versionsAgree,
  writesVersionFiles,
} from '../lib/release-policy.mjs';
import { scratchGit, withTempDir, writeFiles, writePython, writeRelease } from './helpers.mjs';

const GALA = '[[versionFile]]\npath = "package.json"\nkey = "version"\n';
const LEGACY_GALA = 'kind = "app"\nmanager = "cargo"\n';

test('npm provenance requires both the release tag and verified source commit', () => {
  assert(canAttest('v0.1.0', 'abc', 'refs/tags/v0.1.0', 'abc'));
  assert(!canAttest('v0.1.0', 'abc', 'refs/heads/main', 'abc'));
  assert(!canAttest('v0.1.0', 'abc', 'refs/tags/v0.1.0', 'def'));
  assert(!canAttest('v0.1.0', 'abc', 'refs/tags/v0.1.1', 'abc'));
  assert(!canAttest('v0.1.0', undefined, 'refs/tags/v0.1.0', undefined));
});

test('release tags must be stable versions matching the root package', () => {
  const manifest = '[workspace]\nmembers = []\n[package]\nversion = "0.1.0"\n';
  assert.equal(releaseVersion('v0.1.0', manifest), '0.1.0');
  for (const tag of ['main', '--help', 'v01.1.0', 'v0.1.1', 'v0.1.0\n', 'v0.1.0-rc.1', undefined]) {
    assert.throws(() => releaseVersion(tag, manifest), String(tag));
  }
});

test('the version readers only read their own table', () => {
  assert.equal(
    cargoVersion('[workspace.package]\nversion = "9.9.9"\n\n[package]\nversion = "0.1.1"\n'),
    '0.1.1',
  );
  assert.equal(cargoVersion('[workspace.package]\nversion = "0.1.1"\n'), undefined);
  assert.equal(cargoVersion('[package]\nname = "x"\n\n[dependencies]\nversion = "1"\n'), undefined);
  assert.equal(
    pyprojectVersion('[tool.other]\nversion = "9.9.9"\n\n[project]\nversion = "0.1.1"\n'),
    '0.1.1',
  );
  assert.equal(pyprojectVersion('[tool.other]\nversion = "9.9.9"\n'), undefined);
});

test('versionsAgree checks every manifest against the Cargo version', () => {
  const cargo = '[package]\nversion = "0.1.1"\n';
  const npm = '{"version":"0.1.1"}';
  const treeSitter = '{"metadata":{"version":"0.1.1"}}';
  assert.equal(versionsAgree(cargo, npm, treeSitter), '0.1.1');
  assert.equal(versionsAgree(cargo, npm, treeSitter, '[project]\nversion = "0.1.1"\n'), '0.1.1');
  assert.throws(
    () => versionsAgree(cargo, '{"version":"0.1.0"}', treeSitter),
    /package\.json version "0\.1\.0"/,
  );
  assert.throws(
    () => versionsAgree(cargo, npm, '{"metadata":{"version":"0.1.0"}}'),
    /tree-sitter\.json/,
  );
  assert.throws(() => versionsAgree(cargo, npm, '{}'), /tree-sitter\.json/);
  assert.throws(
    () => versionsAgree(cargo, npm, treeSitter, '[project]\nversion = "0.1.0"\n'),
    /pyproject\.toml/,
  );
  assert.throws(
    () => versionsAgree(cargo, npm, treeSitter, '[project]\nname = "x"\n'),
    /pyproject\.toml/,
  );
  assert.throws(
    () => versionsAgree('[package]\nname = "x"\n', npm, treeSitter),
    /no \[package\] version/,
  );
});

test('package.json and tree-sitter.json must carry the Cargo version', () => {
  withTempDir((root) => {
    writeRelease(root, '0.1.2');
    assert.equal(checkVersions(root), '0.1.2');
    assert.equal(checkVersions(root, 'v0.1.2'), '0.1.2');
    assert.throws(() => checkVersions(root, 'v0.1.3'));
    writeRelease(root, '0.1.2', { npm: '0.1.1' });
    assert.throws(() => checkVersions(root), /package\.json/);
    assert.throws(() => checkVersions(root, 'v0.1.2'), /package\.json/);
    writeRelease(root, '0.1.2', { treeSitter: '0.1.1' });
    assert.throws(() => checkVersions(root), /tree-sitter\.json/);
    writeRelease(root, '0.1.2');
    writePython(root, '0.1.2');
    assert.equal(checkVersions(root), '0.1.2');
    writePython(root, '0.1.1');
    assert.throws(() => checkVersions(root), /pyproject\.toml/);
    writeFiles(root, { 'Cargo.toml': '[workspace.package]\nversion = "0.1.1"\n' });
    assert.throws(() => checkVersions(root), /no \[package\] version/);
  });
});

test('resolve only real tags on main whose version files agree', () => {
  withTempDir((root) => {
    const { run, git, commit } = scratchGit(root);
    writeFiles(root, { '.gala.toml': GALA });
    writeRelease(root, '0.1.0');
    const initial = commit('initial');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('update-ref', 'refs/tags/v0.1.0', 'HEAD');
    assert.equal(resolveRelease('v0.1.0', run), initial);
    git('branch', 'v0.1.2');
    assert.throws(() => resolveRelease('v0.1.2', run));
    git('update-ref', 'refs/tags/v0.1.3', 'HEAD');
    assert.throws(() => resolveRelease('v0.1.3', run));
    assert.throws(() => resolveRelease('--all', run));
    assert.throws(() => resolveRelease(undefined, run));

    writeRelease(root, '0.1.4', { npm: '0.1.3' });
    const stale = commit('package.json left behind', [initial]);
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('update-ref', 'refs/tags/v0.1.4', 'HEAD');
    assert.throws(() => resolveRelease('v0.1.4', run), /package\.json/);

    writeRelease(root, '0.1.5');
    commit('unpromoted', [stale]);
    git('update-ref', 'refs/tags/v0.1.5', 'HEAD');
    assert.throws(() => resolveRelease('v0.1.5', run));
  });
});

test('resolve reads the manifests of a grammar in a subdirectory', () => {
  withTempDir((root) => {
    const grammar = join(root, 'grammar');
    const { git, commit } = scratchGit(root);
    writeFiles(root, { 'Cargo.toml': '[package]\nname = "other"\nversion = "9.9.9"\n' });
    writeFiles(grammar, { '.gala.toml': GALA });
    writeRelease(grammar, '0.1.0');
    writePython(grammar, '0.1.0', true);
    const tagged = commit('initial');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('update-ref', 'refs/tags/v0.1.0', 'HEAD');
    /** @type {(command: string, args: string[], options: object) => any} */
    const run = (command, args, options) =>
      execFileSync(command, args, { ...options, cwd: grammar, stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(resolveRelease('v0.1.0', run), tagged);
    assert(publishesPython(tagged, run));
  });
});

test('resolve checks pyproject.toml and reports whether the tag builds Python distributions', () => {
  withTempDir((root) => {
    const output = join(root, '.output');
    const { run, git, commit } = scratchGit(root);
    writeFiles(root, { '.gitignore': '.output\n', '.gala.toml': GALA });
    const release = (tag) => {
      commit(tag);
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      git('update-ref', `refs/tags/${tag}`, 'HEAD');
    };
    const reported = (tag) => {
      writeFileSync(output, '');
      runCommand('resolve', { TAG: tag, GITHUB_OUTPUT: output }, root);
      const lines = readFileSync(output, 'utf8');
      assert.match(lines, new RegExp(`^commit=${git('rev-parse', `${tag}^{commit}`)}$`, 'm'));
      assert.match(lines, new RegExp(`^policy=${git('rev-parse', 'HEAD')}$`, 'm'));
      return lines.match(/^python=(.*)$/m)?.[1];
    };

    writeRelease(root, '0.1.0');
    release('v0.1.0');
    assert.equal(reported('v0.1.0'), 'false');

    // A pyproject.toml from before the PyPI release has nothing to publish.
    writeRelease(root, '0.1.1');
    writePython(root, '0.1.1');
    release('v0.1.1');
    assert.equal(reported('v0.1.1'), 'false');
    assert(!publishesPython(git('rev-parse', 'v0.1.1'), run));

    writeRelease(root, '0.1.2');
    writePython(root, '0.1.2', true);
    release('v0.1.2');
    assert.equal(reported('v0.1.2'), 'true');
    assert(publishesPython(git('rev-parse', 'v0.1.2'), run));

    writeRelease(root, '0.1.3');
    release('v0.1.3');
    assert.throws(() => resolveRelease('v0.1.3', run), /pyproject\.toml/);
  });
});

test('a tag cut before gala wrote the version files keeps publish-time versions', () => {
  withTempDir((root) => {
    const { run, git, commit } = scratchGit(root);
    writeFiles(root, { '.gala.toml': LEGACY_GALA });
    writeRelease(root, '0.1.1', { npm: '0.1.0' });
    const tagged = commit('legacy release');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('update-ref', 'refs/tags/v0.1.1', 'HEAD');
    assert.equal(resolveRelease('v0.1.1', run), tagged);
    assert.equal(prepareNpm('v0.1.1', root), '0.1.1');
    assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, '0.1.1');
    assert.equal(
      JSON.parse(readFileSync(join(root, 'tree-sitter.json'), 'utf8')).metadata.version,
      '0.1.1',
    );
    assert.throws(() => prepareNpm('v0.1.2', root));

    writeFiles(root, { '.gala.toml': GALA });
    writeRelease(root, '0.1.1', { npm: '0.1.0' });
    assert.throws(() => prepareNpm('v0.1.1', root), /package\.json/);
  });
});

test('a tree without .gala.toml is treated as a legacy release', () => {
  withTempDir((root) => {
    const { run, git, commit } = scratchGit(root);
    writeRelease(root, '0.1.1', { treeSitter: '0.0.9' });
    const tagged = commit('release');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('update-ref', 'refs/tags/v0.1.1', 'HEAD');
    assert.equal(resolveRelease('v0.1.1', run), tagged);
    assert(!writesVersionFiles(undefined));
    assert(writesVersionFiles(GALA));
  });
});

test('check-npm and its older name prepare-npm write the provenance output', () => {
  withTempDir((root) => {
    const output = join(root, '.output');
    writeFiles(root, { '.gala.toml': GALA });
    writeRelease(root, '0.2.0');
    for (const command of ['check-npm', 'prepare-npm']) {
      writeFileSync(output, '');
      runCommand(
        command,
        {
          TAG: 'v0.2.0',
          RELEASE_COMMIT: 'abc',
          GITHUB_REF: 'refs/tags/v0.2.0',
          GITHUB_SHA: 'abc',
          GITHUB_OUTPUT: output,
        },
        root,
      );
      assert.equal(readFileSync(output, 'utf8'), 'provenance=true\n');
      writeFileSync(output, '');
      runCommand(
        command,
        { TAG: 'v0.2.0', GITHUB_REF: 'refs/heads/main', GITHUB_OUTPUT: output },
        root,
      );
      assert.equal(readFileSync(output, 'utf8'), 'provenance=false\n');
    }
    assert.throws(() => runCommand('check-npm', { TAG: 'v0.2.1', GITHUB_OUTPUT: output }, root));
  });
});

test('the versions command checks the grammar root', () => {
  withTempDir((root) => {
    writeRelease(root, '0.3.0');
    runCommand('versions', {}, root);
    writeRelease(root, '0.3.0', { npm: '0.2.0' });
    assert.throws(() => runCommand('versions', {}, root), /package\.json/);
  });
});

test('an unknown command fails instead of passing without doing anything', () => {
  assert.throws(() => runCommand('publish-npm', {}), /unknown command "publish-npm"/);
  assert.throws(() => runCommand(undefined, {}), /unknown command/);
});
