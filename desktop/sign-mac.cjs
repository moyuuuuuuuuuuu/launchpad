const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {signAsync} = require('@electron/osx-sign');
const baseline = require('./mac-signing-baseline.json');
const exec = promisify(execFile);

async function stableSign(options) {
  const profilePath = process.env.LAUNCHPAD_MAC_SIGNING_PROFILE || path.join(os.homedir(), '.config/launchpad-build/signing/mac/identity.json');
  let profile;
  try { profile = JSON.parse(await fs.readFile(profilePath, 'utf8')); }
  catch { throw new Error('缺少固定 Mac 签名身份，已停止打包；请恢复原签名配置，不要生成新身份或改回临时签名。'); }
  if (profile.certificateSha1?.toUpperCase() !== baseline.certificateSha1)
    throw new Error('Mac 签名证书与升级基线不一致，已停止打包，避免隐私授权重新失效。');
  try {
    await exec('/usr/bin/security', ['unlock-keychain', '-p', profile.keychainPassword, profile.keychain]);
  } catch { throw new Error('无法解锁启动台专用签名钥匙串，请检查本机固定签名配置。'); }

  const app = path.resolve(options.app);
  const helper = path.join(app, 'Contents/Resources/agent/native/mac-control');
  const requirement = identifier => `identifier "${identifier}" and certificate leaf = H"${baseline.certificateSha1}"`;
  const previousOptions = options.optionsForFile;
  await signAsync({
    ...options,
    identity: baseline.certificateSha1,
    // This is a pinned local identity, not an Apple Developer ID discovery request.
    identityValidation: false,
    keychain: profile.keychain,
    preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    binaries: [...new Set([...(options.binaries || []), helper])],
    optionsForFile(file) {
      const settings = {...(previousOptions?.(file) || {}), hardenedRuntime: false, timestamp: 'none'};
      const resolved = path.resolve(file);
      if (resolved === app) settings.requirements = '=designated => ' + requirement(baseline.appIdentifier);
      if (resolved === helper) {
        settings.requirements = '=designated => ' + requirement(baseline.helperIdentifier);
        settings.additionalArguments = [...(settings.additionalArguments || []), '--identifier', baseline.helperIdentifier];
      }
      return settings;
    },
  });
  const identities = [];
  for (const [file, identifier] of [[app, baseline.appIdentifier], [helper, baseline.helperIdentifier]]) {
    await exec('/usr/bin/codesign', ['--verify', '--strict', '-R', '=' + requirement(identifier), file]);
    const inspected = await exec('/usr/bin/codesign', ['-d', '-r-', file]);
    identities.push({identifier, designatedRequirement: (inspected.stdout + inspected.stderr).trim()});
  }
  await exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  await fs.writeFile(path.join(path.dirname(app), 'mac-signing-verification.json'), JSON.stringify({
    certificateSha1: baseline.certificateSha1, identities, temporarySigningAllowed: false,
  }, null, 2) + '\n');
  console.log('Mac 主程序和控制组件已使用固定证书签名，并通过升级身份校验。');
}

module.exports = stableSign;
module.exports.sign = stableSign;
