const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
// Only generated files live here; removing them prevents obsolete JS modules surviving a rename.
fs.rmSync(path.join(root, 'dist'), { recursive: true, force: true });
// TypeScript 7 (aliased as @typescript/native) does not export bin/tsc: resolve it from its package manifest.
// The `typescript` name stays on the TypeScript 6 API package for typescript-eslint.
const compilerManifest = require.resolve('@typescript/native/package.json');
const tscBin = path.join(path.dirname(compilerManifest), require(compilerManifest).bin.tsc);
const result = spawnSync(process.execPath, [tscBin], { cwd: root, stdio: 'inherit' });
if (result.status !== 0) process.exit(result.status || 1);
function copyAssets(dir) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const relative = path.join(dir, entry.name);
    if (entry.isDirectory()) copyAssets(relative);
    else if (/\.(png|jpg|jpeg|webp|ttf)$/.test(entry.name)) {
      fs.mkdirSync(path.dirname(path.join(root, 'dist', relative)), { recursive: true });
      fs.copyFileSync(path.join(root, relative), path.join(root, 'dist', relative));
    }
  }
}
copyAssets('src');
