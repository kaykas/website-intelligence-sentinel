#!/usr/bin/env node
let main;
try {
  ({ main } = await import('../dist/cli.js'));
} catch (err) {
  if (err && typeof err === 'object' && 'code' in err && err.code === 'ERR_MODULE_NOT_FOUND') {
    console.error('WIS has not been built yet. Run "npm run build" inside the wis-oss package first.');
    process.exit(1);
  }
  throw err;
}

const exitCode = await main(process.argv.slice(2));
process.exitCode = exitCode;
