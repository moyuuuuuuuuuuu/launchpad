import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { powershellArguments } from './windows-shell.mjs';

const exec = promisify(execFile);

// Use OS hardware metadata, never a friendly name such as "Ethernet" that a
// VPN, Wi-Fi adapter or user may also choose. Unknown types remain manual-only.
export async function readWakeAdapterTypes({ platform = process.platform, run = exec } = {}) {
  const types = new Map(), options = { timeout: 5000, maxBuffer: 2 * 1024 * 1024, windowsHide: true };
  if (platform === 'win32') {
    const script = '@(Get-NetAdapter | Select-Object Name,HardwareInterface,Virtual,NdisPhysicalMedium) | ConvertTo-Json -Compress';
    const { stdout } = await run('powershell.exe', powershellArguments(script), options);
    const parsed = JSON.parse(stdout.trim() || '[]');
    for (const adapter of (Array.isArray(parsed) ? parsed : [parsed])) {
      if (typeof adapter?.Name !== 'string') continue;
      const medium = adapter.NdisPhysicalMedium;
      types.set(adapter.Name, adapter.Virtual === true || adapter.HardwareInterface === false ? 'virtual'
        : adapter.HardwareInterface === true && medium === 14 ? 'ethernet'
        : [1, 9].includes(medium) ? 'wireless' : 'unknown');
    }
  } else if (platform === 'darwin') {
    const { stdout } = await run('/usr/sbin/system_profiler', ['SPNetworkDataType', '-json'], options);
    for (const adapter of JSON.parse(stdout).SPNetworkDataType || []) {
      if (typeof adapter.interface !== 'string') continue;
      types.set(adapter.interface, adapter.hardware === 'AirPort' ? 'wireless'
        : adapter.hardware === 'Ethernet' && /^en\d+$/.test(adapter.interface) ? 'ethernet' : 'unknown');
    }
  }
  return types;
}
