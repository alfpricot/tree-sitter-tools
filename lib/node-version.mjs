// Imported first by every script, so an older Node fails with a clear message
// instead of an obscure error further in. Callers set up Node 26 with
// actions/setup-node before using an action from this repository.
const MINIMUM = 24;
const major = Number(process.versions.node.split('.')[0]);
if (major < MINIMUM) {
  console.error(
    `tree-sitter-tools needs Node ${MINIMUM} or later, but this is Node ${process.versions.node}; run actions/setup-node first.`,
  );
  process.exit(1);
}
