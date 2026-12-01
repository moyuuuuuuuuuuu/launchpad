const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const os = require('node:os');
const files = ['av-helper.exe', 'LaunchpadAVSetup.exe', 'LaunchpadCamera.dll', 'LaunchpadAudio.sys', 'LaunchpadAudio.inf', 'LaunchpadAudio.cat'];

// The manifest is emitted only after the Windows release signature checks pass.
// Requests can select a component, never a command, URL, filename or arguments.
function createAVInstaller({ resources, platform = process.platform, arch = process.arch, windowsBuild = Number(os.release().split('.')[2]) || 0, openPath, activateMacCamera, macCameraReady = async () => false, run = spawn }) {
  const directory = path.join(resources, 'agent/native/av/windows/bin');
  let checkedAt = 0, valid = false;
  const jobs = new Map();
  async function bundleReady() {
    if (Date.now() - checkedAt < 2000) return valid;
    checkedAt = Date.now(); valid = false;
    try {
      const manifest = JSON.parse((await fs.readFile(path.join(directory, 'manifest.json'), 'utf8')).replace(/^\uFEFF/, ''));
      if (manifest.version !== 1 || manifest.platform !== 'win32' || manifest.arch !== arch || manifest.releaseSigned !== true) return false;
      for (const name of files) {
        if (!/^[a-f0-9]{64}$/.test(manifest.sha256?.[name] || '')) return false;
        const actual = createHash('sha256').update(await fs.readFile(path.join(directory, name))).digest('hex');
        if (actual !== manifest.sha256[name]) return false;
      }
      valid = true;
    } catch {}
    return valid;
  }
  async function state(channel) {
    if (channel === 'speaker') return {canInstall:false,state:'idle',message:''};
    const component = channel === 'camera' ? 'camera' : 'audio';
    if (platform === 'win32' && windowsBuild < (component === 'camera' ? 22000 : 19041)) return { canInstall: false, state: 'idle', message: component === 'camera' ? '平板相机共享需要 Windows 11 或更新版本' : '平板音频共享需要 Windows 10 2004 或更新版本' };
    let canInstall = false;
    if (platform === 'win32') canInstall = await bundleReady();
    if (platform === 'darwin') {
      if (component === 'camera') canInstall = await macCameraReady().catch(() => false);
      else canInstall = await fs.access(path.join(resources, 'agent/native/av/build/LaunchpadAudio-1.0.0.pkg')).then(() => true, () => false);
    }
    const job = jobs.get(component);
    return { canInstall, state: job?.state || 'idle', message: job?.message || '' };
  }
  async function install(channel, installed = false) {
    if (!['microphone', 'speaker', 'camera'].includes(channel)) throw new Error('无效音视频组件');
    if (channel === 'speaker') throw new Error('声音共享使用系统音频采集，无需安装驱动');
    const component = channel === 'camera' ? 'camera' : 'audio';
    checkedAt = 0;
    if (!(await state(channel)).canInstall) throw new Error('当前构建未包含可安装的已签名音视频组件');
    if (jobs.get(component)?.state === 'installing') return { status: 'started' };
    if (platform === 'darwin') {
      if (component === 'camera') { await activateMacCamera(); return { status: 'started' }; }
      const error = await openPath(path.join(resources, 'agent/native/av/build/LaunchpadAudio-1.0.0.pkg'));
      if (error) throw new Error(error);
      return { status: 'started' };
    }
    const job = { state: 'installing', message: '' }; jobs.set(component, job);
    let child;
    try { child = run(path.join(directory, 'av-helper.exe'), [component === 'camera' && installed ? '--activate-camera' : '--install-' + component], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }); }
    catch (error) { job.state = 'failed'; job.message = error.message; throw error; }
    let detail = '';
    child.stderr?.on('data', chunk => { detail = (detail + chunk.toString()).slice(-1000); });
    child.once('error', error => { job.state = 'failed'; job.message = error.message; });
    child.once('exit', code => {
      job.state = code === 0 ? 'idle' : code === 1223 ? 'cancelled' : code === 3010 ? 'restart' : 'failed';
      job.message = code === 3010 ? '组件已安装，请先重启电脑，再开启共享' : code === 1223 ? '已取消安装' : code === 0 ? '' : detail || '组件安装未完成，请检查电脑上的系统提示';
      checkedAt = 0;
    });
    return { status: 'started' };
  }
  return { state, install };
}
module.exports = { createAVInstaller };
