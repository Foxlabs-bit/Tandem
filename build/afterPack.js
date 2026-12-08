// Ad-hoc sign so the app runs on Apple Silicon without a paid Developer ID.
const { execSync } = require('child_process');
const path = require('path');
exports.default = async ctx => {
  const app = path.join(ctx.appOutDir, ctx.packager.appInfo.productFilename + '.app');
  execSync(`codesign --force --deep -s - "${app}"`, { stdio: 'inherit' });
};
