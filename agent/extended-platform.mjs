import { execFile } from "node:child_process";
import { readFile, stat, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { powershellArguments } from "./windows-shell.mjs";
import { createHash } from "node:crypto";
import { createMacDisplayWake } from './display-wake.mjs';
const defaultMacDisplayWake = createMacDisplayWake();
export function createWakeDisplay() {
  const mac = createMacDisplayWake();
  return { wake: () => process.platform === 'darwin' ? mac.wake() : wakeDisplay(), close: () => mac.close() };
}
const here = path.dirname(fileURLToPath(import.meta.url));
const quote = (s) => "'" + s.replaceAll("'", "''") + "'";
function run(file, args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        timeout: 20000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        encoding: "utf8",
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
const ps = (script, input) =>
  run("powershell.exe", powershellArguments(script), input);
const native = (command, args = [], input) =>
  run(path.join(here, "native/mac-control"), [command, ...args], input);
export async function getAudioDevices() {
  if (process.platform === "darwin")
    return JSON.parse(await native("audio-devices"));
  if (process.platform === "win32")
    return JSON.parse(
      await ps(
        (await readFile(path.join(here, "audio-windows.ps1"), "utf8")) +
          "\n[LaunchpadEndpoints]::Snapshot() | ConvertTo-Json -Depth 6 -Compress",
      ),
    );
  throw new Error("当前系统不支持音频设备切换");
}
export async function setAudioDevice(direction, id) {
  if (
    !["input", "output"].includes(direction) ||
    typeof id !== "string" ||
    !id ||
    id.length > 1024
  )
    throw new Error("音频设备选择无效");
  if (process.platform === "darwin")
    return JSON.parse(await native("audio-select", [direction, id]));
  if (process.platform === "win32") {
    await ps(
      (await readFile(path.join(here, "audio-windows.ps1"), "utf8")) +
        "\n[LaunchpadEndpoints]::Select(" +
        quote(id) +
        "," +
        (direction === "input" ? 1 : 0) +
        ")",
    );
    return getAudioDevices();
  }
  throw new Error("当前系统不支持此操作");
}
export async function setMicrophoneMuted(muted) {
  if (typeof muted !== "boolean") throw new Error("麦克风静音值无效");
  if (process.platform === "darwin")
    return JSON.parse(await native("mic-mute", [String(muted)]));
  if (process.platform === "win32")
    return JSON.parse(
      await ps(
        (await readFile(path.join(here, "audio-windows.ps1"), "utf8")) +
          "\n[LaunchpadEndpoints]::Mute($" +
          muted +
          ") | ConvertTo-Json -Compress",
      ),
    );
  throw new Error("当前系统不支持麦克风控制");
}
export async function readClipboard() {
  if (process.platform === "darwin")
    return JSON.parse(await native("clipboard-read"));
  if (process.platform === "win32") {
    const text = await ps(
      "Add-Type -AssemblyName System.Windows.Forms; @{text=[System.Windows.Forms.Clipboard]::GetText()} | ConvertTo-Json -Compress",
    );
    return JSON.parse(text);
  }
  throw new Error("当前系统不支持剪贴板");
}
export async function writeClipboard(text) {
  if (typeof text !== "string" || Buffer.byteLength(text) > 200000)
    throw new Error("剪贴板文字最多 200 KB");
  if (process.platform === "darwin") {
    await native("clipboard-write", [], text);
    return;
  }
  if (process.platform === "win32") {
    await ps(
      "Add-Type -AssemblyName System.Windows.Forms; $text=[Console]::In.ReadToEnd(); if($text.Length -eq 0){[System.Windows.Forms.Clipboard]::Clear()}else{[System.Windows.Forms.Clipboard]::SetText($text)}",
      text,
    );
    return;
  }
  throw new Error("当前系统不支持剪贴板");
}
export async function wakeDisplay() {
  if (process.platform === "darwin") {
    await defaultMacDisplayWake.wake();
    return;
  }
  if (process.platform === "win32") {
    await ps(
      `Add-Type 'using System;using System.Runtime.InteropServices;public class LPWake{[DllImport("kernel32.dll")]public static extern uint SetThreadExecutionState(uint f);}';if([LPWake]::SetThreadExecutionState(2) -eq 0){throw 'Unable to wake display'}`,
    );
    return;
  }
  throw new Error("当前系统不支持唤醒屏幕");
}
export async function validateShortcut(name, target, kind) {
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.trim().length > 80 ||
    typeof target !== "string" ||
    target.length > 2048
  )
    throw new Error("快捷入口名称或地址无效");
  let normalized;
  if (kind === "website") {
    let u;
    try {
      u = new URL(target);
    } catch {
      throw new Error("请输入完整的 http 或 https 网站地址");
    }
    if (!["http:", "https:"].includes(u.protocol) || u.username || u.password)
      throw new Error("仅支持不含账号密码的 http 或 https 网站地址");
    normalized = u.href;
  } else if (kind === "folder") {
    if (!path.isAbsolute(target))
      throw new Error("请输入电脑上文件夹的绝对路径");
    normalized = await realpath(target).catch(() => null);
    if (!normalized || !(await stat(normalized)).isDirectory())
      throw new Error("电脑上找不到该文件夹");
  } else throw new Error("快捷入口类型无效");
  return {
    id: createHash("sha256")
      .update(kind + ":" + normalized)
      .digest("hex")
      .slice(0, 24),
    name: name.trim(),
    target: normalized,
    kind,
  };
}
export async function openShortcut(app) {
  if (!["website", "folder"].includes(app.kind))
    throw new Error("快捷入口类型无效");
  const validated = await validateShortcut(app.name, app.target, app.kind);
  if (process.platform === "darwin")
    await run("/usr/bin/open", ["--", validated.target]);
  else if (process.platform === "win32")
    await run("explorer.exe", [validated.target]);
  else throw new Error("当前系统不支持快捷入口");
  return { mode: "launched" };
}
