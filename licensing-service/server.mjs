import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { createLicensingService } from './service.mjs';
import { createLicensingHttpServer } from './http.mjs';
import {startOperatorServer} from './operator.mjs';
import { loadServiceConfig } from './config.mjs';
import { createAdminHttpServer } from './admin-http.mjs';
import { createAdminCredentialStore } from './admin-credentials.mjs';
import { createManagementBridge } from './management-bridge.mjs';
import { readFile, stat } from 'node:fs/promises';
import { createExceptionReporter } from './exception-reporting.mjs';

export async function startLicensingService(filename) {
  const config = await loadServiceConfig(filename), service = await createLicensingService({...config.service,onPaymentNotificationEvent:value=>console.error(JSON.stringify(value))});
  let operator, admin, bridge, http, exceptions;
  try {
    exceptions = createExceptionReporter();
    if(process.env.LAUNCHPAD_OPERATOR_ENABLED==='1')operator=await startOperatorServer({service,dataDir:config.service.dataDir});
    if (process.env.LAUNCHPAD_MANAGEMENT_TOKEN_FILE) {
      const tokenFile = process.env.LAUNCHPAD_MANAGEMENT_TOKEN_FILE, info = await stat(tokenFile);
      if (!info.isFile() || info.size > 1024 || process.platform !== 'win32' && (info.mode & 0o077)) throw new Error('管理通道凭据文件权限无效');
      const token = (await readFile(tokenFile, 'utf8')).trim();
      const port = Number(process.env.LAUNCHPAD_MANAGEMENT_PORT ?? 7195);
      if (!Number.isInteger(port) || port < 1 || port > 65535 || port === config.listen.port || port === config.admin?.listen.port) throw new Error('管理通道端口无效');
      bridge = createManagementBridge({ service, token }); await bridge.listen({ port });
    } else if (config.admin) {
      const credentials = await createAdminCredentialStore({ dataDir: config.service.dataDir, ...config.admin.http });
      admin = createAdminHttpServer({ service, ...config.admin.http, ...credentials }); await admin.listen(config.admin.listen);
    }
    http = createLicensingHttpServer({
      service, ...config.http,
      gatewayBind: process.env.LAUNCHPAD_GATEWAY_BIND,
      gatewayPeer: process.env.LAUNCHPAD_GATEWAY_PEER,
      onError: ({ requestId, status }) => { console.error(JSON.stringify({ event: 'request-failed', requestId, status })); exceptions.report({ requestId, status }); },
    });
    const close=http.close.bind(http);http.close=async()=>{try{await bridge?.close();await admin?.close();await operator?.close();}finally{await close();await exceptions.close();}};
    await http.listen(config.listen); return http;
  } catch (error) { await bridge?.close();await admin?.close();await operator?.close();if (http) await http.close();else await service.close(); await exceptions?.close(); throw error; }
}
export async function runLicensingService(filename=process.env.LAUNCHPAD_LICENSE_CONFIG) {
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('授权服务需要 Node.js 24 或以上版本');
    const http = await startLicensingService(filename);
    console.log('授权服务已启动；支付入口仍关闭。');
    let stopping = false;
    const stop = async () => { if (stopping) return; stopping = true; await http.close(); };
    process.once('SIGTERM', () => { stop().catch(() => { process.exitCode = 1; }); });
    process.once('SIGINT', () => { stop().catch(() => { process.exitCode = 1; }); });
    return http;
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {await runLicensingService();}
  catch { console.error('授权服务启动失败，请检查配置、密钥权限、Node 版本和数据目录占用；未打印敏感内容。'); process.exitCode = 1; }
}
