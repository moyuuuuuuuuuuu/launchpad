const fs = require('node:fs');
const path = require('node:path');
const directory = path.resolve(__dirname,'../agent/native/av/free/build');
const file = fs.readFileSync(path.join(directory,'system-audio-helper.exe'));
if (file.length < 256 || file.toString('ascii',0,2)!=='MZ') throw new Error('缺少有效的 Windows 声音共享组件');
const pe = file.readUInt32LE(0x3c);
if (pe+6>file.length || file.readUInt32LE(pe)!==0x4550 || file.readUInt16LE(pe+4)!==0x8664) throw new Error('声音共享组件必须是 Windows x64 PE 文件');
fs.accessSync(path.join(directory,'miniaudio-LICENSE.txt'));
console.log('Windows 免驱声音共享组件及许可证检查通过');
