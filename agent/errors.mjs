export function operationError(error, operation = '') {
  const message = String(error?.message || '操作失败');
  if (/1002|-1743|not authorized|不允许发送按键|not allowed.*keystroke/i.test(message)) return 'Mac 拒绝了系统操作，请在电脑控制端打开权限设置，允许辅助功能 / 自动化后重试';
  if (/Application can.t be found|应用路径已失效|ENOENT/i.test(message) && operation === 'launch') return '应用路径已失效或无法识别，请在电脑上确认安装位置后重新添加';
  if (message.startsWith('Command failed:')) return operation === 'launch' ? '电脑无法打开该应用，请确认安装路径有效，并更新电脑控制端' : '电脑未能执行操作，请在电脑控制端检查系统权限';
  return message.slice(0, 240);
}
