// Windows PowerShell 5.1 otherwise writes redirected output in the OEM code page.
export function powershellArguments(script) {
  const prelude = "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; " +
    "$OutputEncoding=[Console]::InputEncoding=[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);\n";
  return ['-STA', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(prelude + script, 'utf16le').toString('base64')];
}

export function launchResult(result) {
  return {
    mode: result.mode === 'activated' ? 'activated' : 'launched',
    ...(result.focused === false ? { warningCode: 'window-pending', warning: '已请求打开应用；若窗口未切换，请确认应用已完成启动' } : {})
  };
}
