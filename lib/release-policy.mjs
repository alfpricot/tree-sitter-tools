// Checks a release before anything is published: the tag names a stable
// version on main, every version file agrees with it, and the npm publish job
// may attest provenance.
//
//   tree-sitter-release-policy resolve     writes `commit`, `policy`, and `python`
//   tree-sitter-release-policy check-npm   writes `provenance` (alias: prepare-npm)
//   tree-sitter-release-policy versions    checks the working tree's version files

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { hasTomlTable, tomlString } from './toml.mjs';

/** @param {string} manifest */
export function cargoVersion(manifest) {
  return tomlString(manifest, 'package', 'version');
}

/** @param {string} manifest */
export function pyprojectVersion(manifest) {
  return tomlString(manifest, 'project', 'version');
}

/**
 * @param {string | undefined} tag
 * @param {string} manifest
 */
export function releaseVersion(tag, manifest) {
  assert(
    /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag ?? ''),
    'Expected a stable release tag such as v0.1.1',
  );
  const version = cargoVersion(manifest);
  assert.equal(version, tag?.slice(1), 'Release tag must match the root Cargo package version');
  return /** @type {string} */ (version);
}

// gala writes package.json, tree-sitter.json, and pyproject.toml in the
// release commit along with Cargo.toml, and the generated parser embeds
// tree-sitter.json's version, so a disagreement means the commit was not cut
// by a release. `pyproject` is undefined for a tree without Python bindings.
/**
 * @param {string} version
 * @param {string} packageJson
 * @param {string} treeSitterJson
 * @param {string} [pyproject]
 */
export function versionsMatch(version, packageJson, treeSitterJson, pyproject) {
  const npmVersion = JSON.parse(packageJson).version;
  assert.equal(
    npmVersion,
    version,
    `package.json version "${npmVersion}" must match Cargo.toml version "${version}"`,
  );
  const treeSitterVersion = JSON.parse(treeSitterJson).metadata?.version;
  assert.equal(
    treeSitterVersion,
    version,
    `tree-sitter.json metadata.version "${treeSitterVersion}" must match Cargo.toml version "${version}"`,
  );
  if (pyproject === undefined) return;
  const pythonVersion = pyprojectVersion(pyproject);
  assert.equal(
    pythonVersion,
    version,
    `pyproject.toml version "${pythonVersion}" must match Cargo.toml version "${version}"`,
  );
}

// The one version check: Verify (through ci-policy's `versions`) and a release
// read every manifest with the same section-scoped readers.
/**
 * @param {string} cargoToml
 * @param {string} packageJson
 * @param {string} treeSitterJson
 * @param {string} [pyproject] undefined for a tree without Python bindings
 */
export function versionsAgree(cargoToml, packageJson, treeSitterJson, pyproject) {
  const version = cargoVersion(cargoToml);
  assert(version, 'Cargo.toml has no [package] version');
  versionsMatch(version, packageJson, treeSitterJson, pyproject);
  return version;
}

// A release cut before gala wrote package.json and tree-sitter.json (its
// .gala.toml lists no [[versionFile]]) left those two files at an older
// version; the publish jobs set them from the tag for such a tag, as they did
// when it was cut, so an already published tag can still be re-dispatched.
/** @param {string | undefined} galaToml */
export function writesVersionFiles(galaToml) {
  return /^\[\[versionFile\]\]\s*$/m.test(galaToml ?? '');
}

/**
 * @typedef {(command: string, args: string[], options: object) => any} Run
 */

/**
 * @param {string | undefined} tag
 * @param {Run} [run]
 */
export function resolveRelease(tag, run = execFileSync) {
  // Validate before passing the ref to git; branch names and option-like input fail closed.
  releaseVersion(tag, `[package]\nversion = "${tag?.slice(1)}"\n`);
  const git = (args) => String(run('git', args, { encoding: 'utf8' })).trim();
  const commit = git(['rev-parse', '--verify', `refs/tags/${tag}^{commit}`]);
  git(['merge-base', '--is-ancestor', commit, 'refs/remotes/origin/main']);
  const version = releaseVersion(tag, git(['show', `${commit}:./Cargo.toml`]));
  const ls = git(['ls-tree', '--name-only', commit, '--', '.gala.toml']);
  if (!writesVersionFiles(ls && git(['show', `${commit}:./.gala.toml`]))) return commit;
  const python = git(['ls-tree', '--name-only', commit, '--', 'pyproject.toml']);
  versionsMatch(
    version,
    git(['show', `${commit}:./package.json`]),
    git(['show', `${commit}:./tree-sitter.json`]),
    python ? git(['show', `${commit}:./pyproject.toml`]) : undefined,
  );
  return commit;
}

// Only a tag whose pyproject.toml configures cibuildwheel builds the
// distributions a release publishes to PyPI; a tag without pyproject.toml, or
// with one that predates the PyPI release, has nothing to publish there.
/**
 * @param {string} commit
 * @param {Run} [run]
 */
export function publishesPython(commit, run = execFileSync) {
  const git = (args) => String(run('git', args, { encoding: 'utf8' })).trim();
  if (git(['ls-tree', '--name-only', commit, '--', 'pyproject.toml']) === '') return false;
  return hasTomlTable(git(['show', `${commit}:./pyproject.toml`]), 'tool.cibuildwheel');
}

/**
 * With a tag, the working tree must be that release; without one (Verify),
 * the version files only have to agree with each other.
 * @param {string} [root] grammar root directory
 * @param {string} [tag]
 */
export function checkVersions(root = process.cwd(), tag) {
  const read = (name) => readFileSync(join(root, name), 'utf8');
  const manifest = read('Cargo.toml');
  const python = existsSync(join(root, 'pyproject.toml')) ? read('pyproject.toml') : undefined;
  if (tag === undefined) {
    return versionsAgree(manifest, read('package.json'), read('tree-sitter.json'), python);
  }
  const version = releaseVersion(tag, manifest);
  versionsMatch(version, read('package.json'), read('tree-sitter.json'), python);
  return version;
}

/**
 * Checks package.json and tree-sitter.json against the tag; for a legacy tag
 * (see writesVersionFiles) it writes the tag's version into both instead.
 * @param {string | undefined} tag
 * @param {string} [root] grammar root directory
 */
export function prepareNpm(tag, root = process.cwd()) {
  const galaToml = join(root, '.gala.toml');
  if (writesVersionFiles(existsSync(galaToml) ? readFileSync(galaToml, 'utf8') : '')) {
    return checkVersions(root, tag);
  }
  const version = releaseVersion(tag, readFileSync(join(root, 'Cargo.toml'), 'utf8'));
  for (const name of ['package.json', 'tree-sitter.json']) {
    const path = join(root, name);
    const data = JSON.parse(readFileSync(path, 'utf8'));
    if (name === 'package.json') data.version = version;
    else data.metadata.version = version;
    writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
  }
  return version;
}

/**
 * @param {string | undefined} tag
 * @param {string | undefined} commit
 * @param {string | undefined} ref
 * @param {string | undefined} sha
 */
export function canAttest(tag, commit, ref, sha) {
  return Boolean(commit) && ref === `refs/tags/${tag}` && sha === commit;
}

// The publish jobs can run this script from main while the workflow file comes
// from the dispatched ref, so an older workflow can name a command this
// version no longer has; that must fail the job, not pass it doing nothing.
// prepare-npm is the name workflows used before check-npm.
/**
 * @param {string | undefined} command
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [root] grammar root directory
 */
export function runCommand(command, env = process.env, root = process.cwd()) {
  if (command === 'resolve') {
    /** @type {Run} */
    const run = (file, args, options) => execFileSync(file, args, { ...options, cwd: root });
    const commit = resolveRelease(env.TAG, run);
    const policy = String(run('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' })).trim();
    const python = publishesPython(commit, run);
    appendFileSync(
      /** @type {string} */ (env.GITHUB_OUTPUT),
      `commit=${commit}\npolicy=${policy}\npython=${python}\n`,
    );
  } else if (command === 'check-npm' || command === 'prepare-npm') {
    prepareNpm(env.TAG, root);
    const provenance = canAttest(env.TAG, env.RELEASE_COMMIT, env.GITHUB_REF, env.GITHUB_SHA);
    appendFileSync(/** @type {string} */ (env.GITHUB_OUTPUT), `provenance=${provenance}\n`);
  } else if (command === 'versions') {
    const version = checkVersions(root);
    console.log(`Every version file matches Cargo.toml version ${version}`);
  } else {
    throw new Error(`release-policy: unknown command ${JSON.stringify(command)}`);
  }
}
