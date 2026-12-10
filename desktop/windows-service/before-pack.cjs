module.exports = async context => {
  if (context.electronPlatformName === 'win32') {
    await (await import('./prepare.mjs')).prepareServiceWrapper();
    await require('node:fs/promises').writeFile(require('node:path').join(__dirname, 'build-version.json'), JSON.stringify({ version: context.packager.appInfo.version }));
  }
};
