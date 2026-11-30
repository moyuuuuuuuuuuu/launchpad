#!/bin/zsh
cd -- "${0:A:h}"
if ! command -v node >/dev/null 2>&1 && [[ -f "$HOME/.nvm/nvm.sh" ]]; then
  source "$HOME/.nvm/nvm.sh"
fi
if ! command -v node >/dev/null 2>&1; then
  print '请先安装 Node.js 20 或更新版本：https://nodejs.org/'
  read 'reply?按回车退出'; exit 1
fi
if [[ ! -f agent/node_modules/bonjour-service/package.json ]]; then
  print '首次从源码运行，请先在此目录执行：npm --prefix agent ci'
  print '也可直接使用随附的 Mac 安装包，无需安装 Node.js。'
  read 'reply?按回车退出'; exit 1
fi
node agent/server.mjs
read 'reply?控制端已停止。按回车关闭'
