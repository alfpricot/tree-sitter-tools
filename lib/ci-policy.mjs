// Decides which Verify jobs a change needs, and whether the jobs that did not
// run were meant to be skipped.
//
//   tree-sitter-ci-policy changes    writes `build`, `rust`, `scanner`, and
//                                    `windows`, plus `python` and `wheels` for
//                                    a grammar with a pyproject.toml
//   tree-sitter-ci-policy verify     checks the job results in JOB_RESULTS
//   tree-sitter-ci-policy versions   checks every version file agrees

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

import { DEFAULT_CONFIG, DEFAULT_JOBS, grammarFacts, loadConfig, matchesPath } from './config.mjs';
import { checkVersions } from './release-policy.mjs';

export { versionsAgree } from './release-policy.mjs';

/** @typedef {import('./config.mjs').Config} Config */

// Only prose and repository metadata that nothing builds or tests can skip the
// build jobs. LICENSE (package check), .editorconfig (formatter), and
// .gitattributes (line endings) are read by them, so they are not listed. A
// configured build path never counts as prose.
/**
 * @param {string[]} files
 * @param {Config} [config]
 */
export function docsOnly(files, config = DEFAULT_CONFIG) {
  return (
    files.length > 0 &&
    files.every(
      (path) =>
        /^(?:[^/]+\.md|docs\/.*\.md|NOTICE|\.github\/(?:CODEOWNERS|dependabot\.yml))$/.test(path) &&
        !matchesPath(path, config.buildPaths),
    )
  );
}

// What the crates compile or embed, plus the workflow that defines the floor build.
/**
 * @param {string[]} files
 * @param {Config} [config]
 */
export function needsRustFloor(files, config = DEFAULT_CONFIG) {
  return files.some(
    (path) =>
      /^(?:grammar(?:\.js$|\/)|src\/|queries\/|Cargo\.|bindings\/rust\/|\.github\/workflows\/verify\.yml$)/.test(
        path,
      ) || matchesPath(path, config.buildPaths),
  );
}

/** @param {string[]} files */
export function needsScannerFuzz(files) {
  return files.some((path) => /^(?:src\/scanner\.c|\.github\/workflows\/verify\.yml)$/.test(path));
}

// What the addon build or its tests treat differently on Windows: the binding
// and its manifest, the C sources MSVC compiles (the generated parser, the
// hand-written scanner, and the headers they include), line ending rules, and
// the workflow that defines the job. A grammar change always regenerates
// src/parser.c, so it is covered here too.
/** @param {string[]} files */
export function needsWindowsBinding(files) {
  return files.some((path) =>
    /^(?:bindings\/node\/|binding\.gyp$|package(?:-lock)?\.json$|src\/(?:parser|scanner)\.c$|src\/tree_sitter\/|\.gitattributes$|\.nvmrc$|\.github\/workflows\/verify\.yml$)/.test(
      path,
    ),
  );
}

// What the Python package compiles, ships, or tests against.
/**
 * @param {string[]} files
 * @param {Config} [config]
 */
export function needsPython(files, config = DEFAULT_CONFIG) {
  return files.some(
    (path) =>
      /^(?:bindings\/python\/|pyproject\.toml$|setup\.py$|src\/|queries\/|\.github\/workflows\/verify\.yml$)/.test(
        path,
      ) || matchesPath(path, config.pythonPaths),
  );
}

// A wheel build takes minutes on two platforms, and a release cannot retry a
// broken one under the same version, so it runs when the build itself changes
// and on every pull request into main.
/**
 * @param {string[]} files
 * @param {string} base the pull request's base branch
 */
export function needsWheels(files, base) {
  return (
    base === 'main' ||
    files.some((path) =>
      /^(?:pyproject\.toml|setup\.py|bindings\/python\/.*\.c|\.github\/workflows\/(?:verify|release)\.yml)$/.test(
        path,
      ),
    )
  );
}

// Without rename detection, so moving a source file into a prose path still
// lists the path it left.
/**
 * @param {string} base
 * @param {string} head
 * @param {(command: string, args: string[], options: object) => any} [run]
 */
export function changedPaths(base, head, run = execFileSync) {
  return String(
    run('git', ['diff', '--no-renames', '--relative', '--name-only', '-z', `${base}...${head}`], {
      encoding: 'utf8',
    }),
  )
    .split('\0')
    .filter(Boolean);
}

// A pure title/body edit carries no new commit, so the head SHA is unchanged
// from whatever run last built it, but only when that prior run actually
// succeeded. Skipping on the strength of "no code diff" alone lets an edit made
// after a failed or still-in-flight build for this exact SHA post a green
// result that overwrites it. A base-branch retarget always needs a full run
// regardless of `priorVerified`.
/**
 * @param {{ action?: string, changes?: { base?: unknown } }} event
 * @param {boolean} priorVerified
 */
export function canSkipEditedBuild(event, priorVerified) {
  return event.action === 'edited' && !event.changes?.base && priorVerified;
}

/**
 * @typedef {{
 *   build: boolean, rust: boolean, scanner: boolean, windows: boolean,
 *   python?: boolean, wheels?: boolean,
 * }} Plan
 * @typedef {{
 *   eventName: string | undefined,
 *   event: any,
 *   ref?: string,
 *   priorVerified?: boolean,
 *   python?: boolean,
 *   wheels?: boolean,
 *   config?: Config,
 * }} PlanInput
 */

/**
 * Every event but a pull request runs the whole matrix, except the scanner
 * fuzz, the wheel build (the pull request into main has already run it), and
 * the Windows addon build on a push to a branch other than main (the pull
 * request that brought the change there already ran it when its paths called
 * for it); a manual run builds it on any branch. A change of base branch runs the whole
 * matrix too, and the wheel build when the new base is main, since the runs
 * before the change did not plan it. `python` and `wheels` come from the
 * grammar's pyproject.toml; without one the plan has no Python outputs.
 * @param {PlanInput} input
 * @param {(base: string, head: string) => string[]} [paths]
 * @returns {Plan}
 */
export function plan(input, paths = changedPaths) {
  const { eventName, event, ref, priorVerified = false, config = DEFAULT_CONFIG } = input;
  const python = input.python ?? false;
  const wheels = python && (input.wheels ?? false);
  /** @type {Plan} */
  let result;
  if (eventName !== 'pull_request') {
    result = {
      build: true,
      rust: true,
      scanner: false,
      windows: ref === 'refs/heads/main' || eventName === 'workflow_dispatch',
      python: true,
      wheels: false,
    };
  } else if (canSkipEditedBuild(event, priorVerified)) {
    result = {
      build: false,
      rust: false,
      scanner: false,
      windows: false,
      python: false,
      wheels: false,
    };
  } else {
    const { base, head } = event.pull_request;
    const files = paths(base.sha, head.sha);
    const build = !docsOnly(files, config);
    result = {
      build,
      rust: needsRustFloor(files, config),
      scanner: needsScannerFuzz(files),
      windows: needsWindowsBinding(files),
      python: needsPython(files, config),
      wheels: build && needsWheels(files, base.ref),
    };
    if (event.changes?.base) {
      result = {
        ...result,
        build: true,
        rust: true,
        windows: true,
        python: true,
        wheels: needsWheels(files, base.ref),
      };
    }
  }
  if (!python) {
    delete result.python;
    delete result.wheels;
  } else if (!wheels) {
    result.wheels = false;
  }
  return result;
}

/** @param {Plan} result */
export function formatPlan(result) {
  return Object.entries(result)
    .map(([key, value]) => `${key}=${value}\n`)
    .join('');
}

// Outputs that are false on a full run (the scanner fuzz and the wheel build
// run only when asked for), so a job behind one runs only when it is 'true'.
const OPT_IN = new Set(['scanner', 'wheels']);

/**
 * @param {string} output
 * @param {Record<string, string>} outputs
 */
function plannedSkip(output, outputs) {
  if (outputs.build === 'false') return true;
  return OPT_IN.has(output) ? outputs[output] !== 'true' : outputs[output] === 'false';
}

// A draft pull request skips the build jobs, so its aggregate fails rather
// than report a green check over work that never ran; marking it ready for
// review triggers the full run. A job in `needs` without an entry in `jobs`
// must succeed; `pr-title` runs on pull requests only.
/**
 * @param {Record<string, { result: string, outputs?: Record<string, string> }>} needs
 * @param {string | undefined} eventName
 * @param {boolean} [draft]
 * @param {Record<string, string>} [jobs]
 */
export function verifyResults(needs, eventName, draft = false, jobs = DEFAULT_JOBS) {
  assert(!draft, 'Draft pull requests require a full verification run');
  const outputs = needs.changes?.outputs ?? {};
  for (const [job, value] of Object.entries(needs)) {
    let expected = 'success';
    if (job === 'pr-title' && eventName !== 'pull_request') expected = 'skipped';
    if (Object.hasOwn(jobs, job) && plannedSkip(jobs[job], outputs)) expected = 'skipped';
    assert.equal(value.result, expected, `${job} must finish as ${expected}`);
  }
}

/**
 * @param {string | undefined} command
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [root] grammar root directory
 */
export function runCommand(command, env = process.env, root = process.cwd()) {
  if (command === 'changes') {
    const config = loadConfig(root);
    const facts = grammarFacts(root);
    const event = JSON.parse(readFileSync(/** @type {string} */ (env.GITHUB_EVENT_PATH), 'utf8'));
    const result = plan(
      {
        eventName: env.GITHUB_EVENT_NAME,
        event,
        ref: env.GITHUB_REF,
        priorVerified: env.PRIOR_VERIFIED === 'true',
        python: facts.python,
        wheels: facts.wheels,
        config,
      },
      (base, head) =>
        changedPaths(base, head, (file, args, options) =>
          execFileSync(file, args, { ...options, cwd: root }),
        ),
    );
    appendFileSync(/** @type {string} */ (env.GITHUB_OUTPUT), formatPlan(result));
  } else if (command === 'verify') {
    verifyResults(
      JSON.parse(/** @type {string} */ (env.JOB_RESULTS)),
      env.GITHUB_EVENT_NAME,
      env.IS_DRAFT === 'true',
      loadConfig(root).jobs,
    );
  } else if (command === 'versions') {
    const version = checkVersions(root);
    console.log(`Every version file matches Cargo.toml version ${version}`);
  } else {
    throw new Error(`ci-policy: unknown command ${JSON.stringify(command)}`);
  }
}
