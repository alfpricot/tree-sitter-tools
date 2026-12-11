import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Runs `body` with a fresh temporary directory and removes it afterwards.
 * @template T
 * @param {(root: string) => T} body
 * @returns {T}
 */
export function withTempDir(body) {
  const root = mkdtempSync(join(tmpdir(), 'tree-sitter-tools-'));
  try {
    return body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/**
 * @param {string} root
 * @param {Record<string, string>} files path to contents
 */
export function writeFiles(root, files) {
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
}

/**
 * A grammar's version files, all at `version` unless overridden.
 * @param {string} root
 * @param {string} version
 * @param {{ npm?: string, treeSitter?: string, name?: string }} [overrides]
 */
export function writeRelease(root, version, overrides = {}) {
  const { npm = version, treeSitter = version, name = 'tree-sitter-example' } = overrides;
  writeFiles(root, {
    'Cargo.toml': `[package]\nname = "${name}"\nversion = "${version}"\n`,
    'package.json': `{"name":"${name}","version":"${npm}"}`,
    'tree-sitter.json': `{"metadata":{"version":"${treeSitter}"}}`,
  });
}

/**
 * @param {string} root
 * @param {string} version
 * @param {boolean} [wheels] whether it configures cibuildwheel
 */
export function writePython(root, version, wheels = false) {
  writeFiles(root, {
    'pyproject.toml': `[project]\nversion = "${version}"\n${wheels ? '\n[tool.cibuildwheel]\nbuild = "cp311-*"\n' : ''}`,
  });
}

/**
 * A git runner for a scratch repository. Commits keep the developer's signing
 * key and global hooks out.
 * @param {string} root
 */
export function scratchGit(root) {
  /** @type {(command: string, args: string[], options: object) => any} */
  const run = (command, args, options) =>
    execFileSync(command, args, { ...options, cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  /** @param {string[]} args */
  const git = (...args) => String(run('git', args, { encoding: 'utf8' })).trim();
  /**
   * Commits the whole working tree onto `parents` (default: the current HEAD,
   * if any) and moves HEAD there.
   * @param {string} message
   * @param {string[]} [parents]
   */
  const commit = (message, parents) => {
    git('add', '--all');
    const head = git('for-each-ref', '--format=%(objectname)', 'refs/heads/main');
    const id = git(
      '-c',
      'user.name=Lynn Conway',
      '-c',
      'user.email=lynn.conway@example.com',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      'commit-tree',
      git('write-tree'),
      ...(parents ?? (head ? [head] : [])).flatMap((parent) => ['-p', parent]),
      '-m',
      message,
    );
    git('update-ref', 'HEAD', id);
    return id;
  };
  git('init', '-q', '-b', 'main');
  return { run, git, commit };
}
