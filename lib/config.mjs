// Reads what differs between grammar repositories: an optional
// tree-sitter-tools.json in the grammar root, and the facts the grammar's own
// manifests already state (the crate name, whether it has Python bindings, and
// whether it builds wheels). Most grammars need no config file at all.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { hasTomlTable, tomlString } from './toml.mjs';

export const CONFIG_FILE = 'tree-sitter-tools.json';

/** Every output `ci-policy.mjs changes` can write. */
export const OUTPUTS = Object.freeze(['build', 'rust', 'scanner', 'windows', 'python', 'wheels']);

/** Verify job name to the `changes` output that decides whether it may be skipped. */
export const DEFAULT_JOBS = Object.freeze({
  verify: 'build',
  'node-binding': 'build',
  msrv: 'rust',
  'python-binding': 'python',
  'python-wheels': 'wheels',
});

/**
 * @typedef {{ name: string, dir: string, files: string[] }} CompanionCrate
 * @typedef {{
 *   buildPaths: string[],
 *   pythonPaths: string[],
 *   companionCrates: CompanionCrate[],
 *   jobs: Record<string, string>,
 *   allowNpmBindingTests: boolean,
 * }} Config
 */

const KEYS = ['buildPaths', 'pythonPaths', 'companionCrates', 'jobs', 'allowNpmBindingTests'];
const CRATE_KEYS = ['name', 'dir', 'files'];
// `changes` and `pr-title` have fixed rules of their own in verifyResults.
const RESERVED_JOBS = new Set(['changes', 'pr-title']);

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

function fail(source, message) {
  throw new Error(`${source}: ${message}`);
}

function relativePath(source, where, value) {
  if (typeof value !== 'string' || value === '') {
    fail(source, `${where} must be a non-empty string`);
  }
  // git reports changed paths without a leading ./, so a . segment could never match.
  const dotted = value.split('/').some((part) => part === '.' || part === '..');
  if (value.startsWith('/') || value.includes('\\') || dotted) {
    fail(source, `${where} must be a path relative to the grammar root using "/": ${value}`);
  }
  return value;
}

function pathList(source, key, value) {
  if (!Array.isArray(value)) fail(source, `"${key}" must be an array of path strings`);
  return value.map((entry, index) => relativePath(source, `"${key}"[${index}]`, entry));
}

function companionCrates(source, value) {
  if (!Array.isArray(value)) fail(source, '"companionCrates" must be an array of objects');
  return value.map((crate, index) => {
    const where = `"companionCrates"[${index}]`;
    if (!isObject(crate)) fail(source, `${where} must be an object`);
    for (const key of Object.keys(crate)) {
      if (!CRATE_KEYS.includes(key)) {
        fail(source, `${where} has unknown key "${key}"; expected ${CRATE_KEYS.join(', ')}`);
      }
    }
    if (typeof crate.name !== 'string' || !/^[A-Za-z0-9_-]+$/.test(crate.name)) {
      fail(source, `${where}.name must be a crate name`);
    }
    const dir = relativePath(source, `${where}.dir`, crate.dir);
    if (!dir.endsWith('/')) fail(source, `${where}.dir must end with "/": ${dir}`);
    if (!Array.isArray(crate.files) || crate.files.length === 0) {
      fail(source, `${where}.files must be a non-empty array of path strings`);
    }
    const files = crate.files.map((file, i) => relativePath(source, `${where}.files[${i}]`, file));
    return { name: crate.name, dir, files };
  });
}

function jobs(source, value) {
  if (!isObject(value)) fail(source, '"jobs" must be an object of job name to output name');
  for (const [job, output] of Object.entries(value)) {
    if (RESERVED_JOBS.has(job)) fail(source, `"jobs" cannot map "${job}"`);
    if (typeof output !== 'string' || !OUTPUTS.includes(output)) {
      fail(source, `"jobs"."${job}" must be one of ${OUTPUTS.join(', ')}`);
    }
  }
  return { ...DEFAULT_JOBS, ...value };
}

/**
 * Validates config file contents and fills in the defaults.
 * @param {string} text
 * @param {string} [source] named in error messages
 * @returns {Config}
 */
export function parseConfig(text, source = CONFIG_FILE) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    fail(source, `not valid JSON: ${/** @type {Error} */ (error).message}`);
  }
  if (!isObject(data)) fail(source, 'must contain a JSON object');
  for (const key of Object.keys(data)) {
    if (!KEYS.includes(key))
      fail(source, `unknown key "${key}"; expected one of ${KEYS.join(', ')}`);
  }
  if (data.allowNpmBindingTests !== undefined && typeof data.allowNpmBindingTests !== 'boolean') {
    fail(source, '"allowNpmBindingTests" must be true or false');
  }
  return {
    buildPaths:
      data.buildPaths === undefined ? [] : pathList(source, 'buildPaths', data.buildPaths),
    pythonPaths:
      data.pythonPaths === undefined ? [] : pathList(source, 'pythonPaths', data.pythonPaths),
    companionCrates:
      data.companionCrates === undefined ? [] : companionCrates(source, data.companionCrates),
    jobs: data.jobs === undefined ? { ...DEFAULT_JOBS } : jobs(source, data.jobs),
    allowNpmBindingTests: data.allowNpmBindingTests ?? true,
  };
}

/** The settings every grammar gets without a config file. */
export const DEFAULT_CONFIG = Object.freeze(parseConfig('{}'));

/**
 * @param {string} [root] grammar root directory
 * @returns {Config}
 */
export function loadConfig(root = process.cwd()) {
  const path = join(root, CONFIG_FILE);
  return existsSync(path) ? parseConfig(readFileSync(path, 'utf8'), path) : parseConfig('{}');
}

/**
 * What the grammar's manifests say about it.
 * @param {string} [root] grammar root directory
 */
export function grammarFacts(root = process.cwd()) {
  const cargo = join(root, 'Cargo.toml');
  const pyproject = join(root, 'pyproject.toml');
  const python = existsSync(pyproject) ? readFileSync(pyproject, 'utf8') : undefined;
  return {
    crate: existsSync(cargo)
      ? tomlString(readFileSync(cargo, 'utf8'), 'package', 'name')
      : undefined,
    python: python !== undefined,
    wheels: python !== undefined && hasTomlTable(python, 'tool.cibuildwheel'),
  };
}

/**
 * A path matches an entry equal to it, or an entry ending in "/" it starts with.
 * @param {string} path
 * @param {readonly string[]} entries
 */
export function matchesPath(path, entries) {
  return entries.some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry));
}
