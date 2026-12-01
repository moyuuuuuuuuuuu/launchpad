const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const directory = __dirname, output = path.join(directory, 'build');
fs.mkdirSync(output, {recursive:true});
const source = path.join(directory, 'LoopbackWindows.cpp'), binary = path.join(output, 'system-audio-helper.exe');
if (process.platform === 'win32' && !process.env.LAUNCHPAD_ZIG) {
  execFileSync('cl.exe', ['/nologo','/std:c++17','/EHsc','/O2','/MT','/utf-8',source,'/Fe:'+binary,'/Fo:'+path.join(output,'LoopbackWindows.obj'),'/link','ole32.lib','uuid.lib','winmm.lib','avrt.lib'], {stdio:'inherit'});
} else {
  if (!process.env.LAUNCHPAD_ZIG) throw new Error('请设置 LAUNCHPAD_ZIG 指向 Zig 交叉编译器，或在 Windows 的 VS x64 开发者命令行构建');
  execFileSync(process.env.LAUNCHPAD_ZIG, ['c++','-target','x86_64-windows-gnu','-std=c++17','-O2',source,'-o',binary,'-lole32','-luuid','-lwinmm','-lavrt'], {stdio:'inherit'});
}
fs.copyFileSync(path.join(directory,'vendor/miniaudio/LICENSE'), path.join(output,'miniaudio-LICENSE.txt'));
console.log('已构建免驱 Windows 系统声音采集组件');
