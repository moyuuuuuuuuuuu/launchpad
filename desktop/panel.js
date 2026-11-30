let state, timer, addressSignature = '', deviceSignature = '';
const $ = s => document.querySelector(s);
function notice(text) { $('#notice').textContent = text; $('#notice').hidden = false; clearTimeout(timer); timer = setTimeout(() => $('#notice').hidden = true, 4000); }
function render(data) {
  state = data; if (document.activeElement !== $('#computer-name')) $('#computer-name').value=data.name; $('#availability-card').hidden = data.os !== 'darwin'; $('#keep-available').checked = data.keepAvailable; $('#availability-state').textContent = data.keepingAwake ? '已启用 · 锁屏后服务保持运行' : '未阻止系统空闲休眠'; if ($('#windows-discovery-note')) $('#windows-discovery-note').hidden = data.os !== 'win32'; $('#version').textContent = 'v' + data.version; $('#service').textContent = data.running ? '控制服务正在运行' : '控制服务未启动'; $('#lamp').classList.toggle('online', data.running);
  $('#error').hidden = !data.error; $('#error').textContent = data.error; $('#retry').hidden = data.running;
  $('#discovery-status').textContent = !data.running ? '服务启动后，平板可发现此电脑' : data.discoveryError ? '自动发现暂不可用，可使用电脑地址手动连接' : '局域网自动发现已启用 · 端口 ' + data.port;
  $('#lock-note').textContent = data.lockAvailable ? '系统锁屏组件可用。' : '锁屏组件暂不可用，请检查安装包与系统版本。';
  $('#test-lock').disabled = !data.lockAvailable;
  $('#code').textContent = data.pairCode ? data.pairCode.slice(0, 3) + ' ' + data.pairCode.slice(3) : '------'; $('#auto-start').checked = data.autoStart;
  $('#renew').disabled = !data.running; $('#copy-code').disabled = !data.pairCode;
  const nextAddresses = JSON.stringify(data.addresses);
  if (nextAddresses !== addressSignature) {
  addressSignature = nextAddresses;
  const addresses = $('#addresses'); addresses.replaceChildren();
  for (const address of data.addresses) { const row = document.createElement('div'); row.className = 'address'; const code = document.createElement('code'); code.textContent = address; const copy = document.createElement('button'); copy.textContent = '复制'; copy.addEventListener('click', () => window.desktop.copy(address).then(() => notice('已复制电脑连接地址'))); row.append(code, copy); addresses.append(row); }
  if (!data.addresses.length) addresses.textContent = '未检测到局域网地址，请先连接 Wi-Fi 或网线。';
  }
  const nextDevices = JSON.stringify(data.devices);
  if (nextDevices !== deviceSignature) {
  deviceSignature = nextDevices;
  const devices = $('#devices'); devices.replaceChildren();
  for (const device of data.devices) { const row = document.createElement('div'); row.className = 'device'; const name = document.createElement('span'); name.textContent = device.name; const remove = document.createElement('button'); remove.textContent = '撤销授权'; remove.addEventListener('click', async () => { render(await window.desktop.revoke(device.id)); notice('已撤销该平板授权'); }); row.append(name, remove); devices.append(row); }
  if (!data.devices.length) devices.textContent = '暂无配对设备';
  }
  $('#permissions').hidden = data.os !== 'darwin';
  $('#permission-note').textContent = data.os === 'darwin' ? '锁屏与应用启动使用系统接口。媒体键可能需要辅助功能授权。' : '可直接测试显示桌面、锁屏和系统截图工具。';
  updateExpiry();
}
function updateExpiry() { if (!state) return; const left = Math.ceil((state.pairExpiry - Date.now()) / 60000); $('#expiry').textContent = !state.running ? '启动控制服务后显示配对码' : left > 0 ? left + ' 分钟内有效' : '配对码已过期，请刷新'; }
async function refresh() { try { render(await window.desktop.state()); } catch (error) { notice(error.message); } }
$('#renew').addEventListener('click', async () => render(await window.desktop.renew()));
$('#retry').addEventListener('click', async () => render(await window.desktop.retry()));
$('#copy-code').addEventListener('click', () => window.desktop.copy(state.pairCode).then(() => notice('已复制配对码')));
$('#auto-start').addEventListener('change', async e => { try { render(await window.desktop.autoStart(e.target.checked)); notice(e.target.checked ? '已启用开机启动' : '已关闭开机启动'); } catch (error) { notice(error.message); refresh(); } });
$('#permissions').addEventListener('click', () => window.desktop.permissions());
for (const action of ['desktop', 'screenshot', 'lock']) $('#test-' + action).addEventListener('click', async () => { try { await window.desktop.test(action); notice(({desktop:'已调用系统显示桌面',screenshot:'已打开系统截图工具',lock:'已调用系统锁屏'})[action]); } catch (error) { notice(error.message.replace(/^Error invoking remote method '[^']+': Error: /,'')); } });
refresh(); setInterval(refresh, 4000); setInterval(updateExpiry, 1000);
window.addEventListener('focus', refresh);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

$('#keep-available').addEventListener('change', async e => { try { render(await window.desktop.keepAvailable(e.target.checked)); } catch (error) { notice(error.message); refresh(); } });

$('#save-name').addEventListener('click', async () => { try { render(await window.desktop.rename($('#computer-name').value)); notice('已更改主机显示名称'); } catch(error) { notice(error.message); } });

$('#share-files').addEventListener('click',async()=>{try{const result=await window.desktop.shareFiles();if(!result.cancelled)notice('已准备 '+result.files.length+' 个文件，请在平板“文件传输”中下载');}catch(error){notice(error.message);}});
$('#open-received').addEventListener('click',async()=>{try{await window.desktop.openReceived();}catch(error){notice(error.message);}});
