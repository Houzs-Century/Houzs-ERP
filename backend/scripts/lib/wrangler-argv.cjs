// Preloaded into wrangler by review-copy-setup.mjs: takes the real arguments from
// standard input, so a database password given to wrangler is never on a command
// line, where every user of the machine can list it.
if (process.argv[2] === '__ARGS_ON_STDIN__') {
  process.argv.splice(2, 1, ...JSON.parse(require('node:fs').readFileSync(0, 'utf8')));
}
