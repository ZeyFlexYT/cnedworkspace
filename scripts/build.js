// Builds the Windows installer with a recent NSIS (see "toolsets" in package.json).
//
// Why: the old NSIS 3.0.4 that electron-builder uses by default makes installers that
// crash on start on recent Windows builds (System.dll access violation).
// The NSIS 3.12 bundle starts makensis through a .cmd wrapper that garbles the build's
// command line on Windows, so we point electron-builder straight at makensis.exe.
//
// Usage: node scripts/build.js [electron-builder arguments...]
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { getMakeNsisPath } = require('app-builder-lib/out/toolsets/windows');

(async () => {
  const nsisToolset = require('../package.json').build.toolsets.nsis;
  delete process.env.ELECTRON_BUILDER_NSIS_DIR;
  const makensis = await getMakeNsisPath(nsisToolset); // downloads the bundle the first time
  const bundleDir = path.dirname(makensis.path);
  const nsisDir = path.join(bundleDir, 'windows');
  const elevate = path.join(nsisDir, 'elevate.exe');
  if (!fs.existsSync(elevate)) fs.copyFileSync(path.join(bundleDir, 'elevate.exe'), elevate);

  const cli = require.resolve('electron-builder/cli.js');
  const result = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_BUILDER_NSIS_DIR: nsisDir }
  });
  process.exit(result.status ?? 1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
