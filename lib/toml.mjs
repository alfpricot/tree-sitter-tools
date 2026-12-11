// Just enough TOML reading for the manifests these scripts check: a string key
// inside one named table. A key with the same name in another table (such as
// [workspace.package] or [tool.other]) is never read by mistake.

function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The body of `[table]`, up to the next table header, or undefined when the
 * manifest has no such table.
 * @param {string} manifest
 * @param {string} table
 */
export function tomlTable(manifest, table) {
  return manifest.split(new RegExp(`^\\[${escape(table)}\\]\\s*$`, 'm'))[1]?.split(/^\[/m)[0];
}

/**
 * @param {string} manifest
 * @param {string} table
 * @param {string} key
 */
export function tomlString(manifest, table, key) {
  return tomlTable(manifest, table)?.match(
    new RegExp(`^${escape(key)}\\s*=\\s*"([^"]+)"\\s*$`, 'm'),
  )?.[1];
}

/**
 * @param {string} manifest
 * @param {string} table
 */
export function hasTomlTable(manifest, table) {
  return tomlTable(manifest, table) !== undefined;
}
