const { spawnSync } = require('node:child_process');
const { provisionHeaders, assertElectronVersion, PINNED } = require('./electron-headers.cjs');

(async () => {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Native build requires reviewed Windows x64 target');
  assertElectronVersion(require('electron/package.json').version);
  const directory = await provisionHeaders();
  const result = spawnSync(process.execPath, [require.resolve('node-gyp/bin/node-gyp.js'),
    'rebuild', `--target=${PINNED.version}`, '--arch=x64', `--nodedir=${directory}`], {
    stdio: 'inherit', env: { ...process.env, npm_package_config_node_gyp_nodedir: directory },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
