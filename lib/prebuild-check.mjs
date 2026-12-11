// Run in a publish job before `npm publish`. A published version is never
// republished, so a tarball without its prebuilt addons has to fail first.
//
//   tree-sitter-prebuild-check   reads `npm pack --dry-run` in the grammar root

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

import { npmPack, packedPaths } from './package-check.mjs';

export const PLATFORMS = Object.freeze(['linux-x64', 'win32-x64']);

/** @param {string} packOutput `npm pack --dry-run --json` output */
export function missingPrebuilds(packOutput) {
  const paths = packedPaths(packOutput);
  return PLATFORMS.filter(
    (platform) =>
      !paths.some((path) => path.startsWith(`prebuilds/${platform}/`) && path.endsWith('.node')),
  );
}

/**
 * @param {{
 *   root?: string,
 *   run?: (command: string, args: string[], options: object) => any,
 *   log?: (line: string) => void,
 * }} [options]
 */
export function runPrebuildCheck({
  root = process.cwd(),
  run = execFileSync,
  log = console.log,
} = {}) {
  const missing = missingPrebuilds(npmPack(root, run));
  assert.deepEqual(missing, [], `The npm tarball has no prebuilt addon for ${missing.join(', ')}`);
  log(`The npm tarball has prebuilt addons for ${PLATFORMS.join(' and ')}`);
}
