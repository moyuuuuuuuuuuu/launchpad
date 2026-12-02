// Run explicitly on macOS after compiling the fixture and helper into work/.
// Only processes spawned by this script may be controlled or killed.
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRunningPlatform } from '../running-platform.mjs';
import { createRunningApps } from '../running-apps.mjs';
const root = fileURLToPath(new URL('../../', import.meta.url));
const fixture = path.join(root, 'work/running-apps-checks/TaskFixture.app/Contents/MacOS/TaskFixture');
const platform = createRunningPlatform({ macHelper: path.join(root, 'work/running-apps-checks/mac-control') });
const children = [], delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function launch(refuse = false) {
  const child = spawn(fixture, refuse ? ['--refuse-quit'] : [], { stdio: ['ignore', 'ignore', 'pipe'] }); children.push(child); child.stderr.on('data', chunk => process.stderr.write(chunk));
  let launched;
  for (let attempt = 0; attempt < 30; attempt++) {
    launched = (await platform.listRunningApps()).find(app => app.pid === child.pid);
    if (launched) break;
    await delay(100);
  }
  assert.ok(launched, 'fixture must appear in the real macOS running-app list');
  const service = createRunningApps({ ...platform, listRunningApps: async () => (await platform.listRunningApps()).filter(app => app.pid === child.pid) });
  return { child, launched, service, id: (await service.list()).apps[0].id };
}
try {
  const normal = await launch();
  assert.equal((await normal.service.act(normal.id, 'activate')).status, 'activated');
  let minimize = 'permission-denied';
  if (normal.launched.canMinimize) {
    assert.equal((await normal.service.act(normal.id, 'minimize')).status, 'minimized');
    assert.equal((await normal.service.list()).apps[0].minimized, true);
    assert.equal((await normal.service.act(normal.id, 'activate')).status, 'activated');
    assert.equal((await normal.service.list()).apps[0].minimized, false); minimize = 'minimized-and-restored';
  } else await assert.rejects(normal.service.act(normal.id, 'minimize'), /辅助功能|窗口/);
  assert.equal((await normal.service.act(normal.id, 'quit')).status, 'exited');
  await assert.rejects(normal.service.act(normal.id, 'quit'), error => error.status === 409);
  const refusing = await launch(true);
  try { assert.equal((await refusing.service.act(refusing.id, 'quit')).status, 'pending'); }
  catch (error) { assert.match(error.message, /应用未接受退出/); }
  assert.equal((await refusing.service.list()).apps.length, 1, 'refused quit must retain its card');
  console.log(JSON.stringify({ macNative: 'passed', realFixtureActivate: true, realFixtureQuit: true, refusalRetainsApp: true, minimize }));
} finally {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill();
}
