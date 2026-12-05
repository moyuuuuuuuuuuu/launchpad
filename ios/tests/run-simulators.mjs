import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`${command} exited ${result.status}`);
};
const json = args => JSON.parse(execFileSync('xcrun', ['simctl', ...args, '-j'], { encoding: 'utf8' }));
const version = value => value.split('.').reduce((sum, n, i) => sum + Number(n) * 100 ** (3 - i), 0);
const sdk = execFileSync('xcrun', ['--sdk', 'iphonesimulator', '--show-sdk-version'], { encoding: 'utf8' }).trim();
const devices = json(['list', 'devices', 'available']).devices;
const runtimes = json(['list', 'runtimes']).runtimes.filter(r => r.isAvailable && r.identifier.includes('.iOS-') && version(r.version) <= version(sdk)).sort((a, b) => version(b.version) - version(a.version));
const runtime = runtimes.find(r => {
  const candidates = devices[r.identifier] || [];
  return candidates.some(d => d.name.startsWith('iPhone')) && candidates.some(d => d.name.startsWith('iPad'));
});
if (!runtime) throw new Error('没有可用的 iOS 模拟器运行时；请在 Xcode Settings → Components 下载 iOS Simulator 后再运行。');
const candidates = devices[runtime.identifier];
const phone = candidates.find(d => d.name.includes('iPhone SE')) || candidates.find(d => d.name.startsWith('iPhone'));
const pad = candidates.find(d => d.name.includes('iPad mini')) || candidates.find(d => d.name.startsWith('iPad'));
const report = [];
fs.mkdirSync(path.join(root, 'work/ios-test-results'), { recursive: true });
for (const [label, template] of [['iPhone', phone], ['iPad', pad]]) {
  const id = execFileSync('xcrun', ['simctl', 'create', `Launchpad ${label} verification`, template.deviceTypeIdentifier, runtime.identifier], { encoding: 'utf8' }).trim();
  const resultPath = `work/ios-test-results/${label}-${Date.now()}.xcresult`;
  try {
    console.log(`Testing ${label}: ${template.name}, ${runtime.name}`);
    run('xcrun', ['simctl', 'boot', id]);
    run('xcrun', ['simctl', 'bootstatus', id, '-b']);
    run('xcodebuild', ['-project', 'ios/Launchpad.xcodeproj', '-scheme', 'Launchpad', '-configuration', 'Debug', '-destination', `platform=iOS Simulator,id=${id}`, '-derivedDataPath', 'work/ios-simulator', '-resultBundlePath', resultPath, '-parallel-testing-enabled', 'NO', 'CODE_SIGNING_ALLOWED=NO', 'test']);
    report.push({ device: label, model: template.name, runtime: runtime.name, result: 'passed', resultBundle: resultPath });
  } finally {
    spawnSync('xcrun', ['simctl', 'shutdown', id], { stdio: 'ignore' });
    spawnSync('xcrun', ['simctl', 'delete', id], { stdio: 'ignore' });
  }
}
fs.writeFileSync(path.join(root, 'work/ios-test-results/summary.json'), JSON.stringify({ sdk, tests: report }, null, 2));
console.log(JSON.stringify(report));
