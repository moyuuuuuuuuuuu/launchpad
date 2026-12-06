// Standalone UI fixture. No agent, keys, email, payment, native storage or installed app is used.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const directory=path.dirname(fileURLToPath(import.meta.url)),web=path.resolve(directory,'../../web');
const original=await readFile(path.join(web,'index.html'),'utf8');
const html=original.replace(/<script[^>]*>[\s\S]*?<\/script>/g,'').replace('</body>','<script src="/licensing.js"></script><script src="/account-ui.js"></script><script src="/account-preview-fixture.js"></script></body>');
const server=createServer(async(req,res)=>{
 try{
  if(req.method!=='GET'){res.writeHead(405);res.end();return;}
  const route=new URL(req.url,'http://localhost').pathname;
  if(route==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(html);return;}
  const filename=route==='/account-preview-fixture.js'?path.join(directory,'account-preview-fixture.js'):path.resolve(web,'.'+route);
  if(route!=='/account-preview-fixture.js'&&!filename.startsWith(web+path.sep)){res.writeHead(403);res.end();return;}
  const bytes=await readFile(filename);res.writeHead(200,{'Content-Type':filename.endsWith('.js')?'text/javascript; charset=utf-8':filename.endsWith('.css')?'text/css; charset=utf-8':'application/octet-stream','Cache-Control':'no-store'});res.end(bytes);
 }catch{res.writeHead(404);res.end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
console.log('ACCOUNT_PREVIEW_URL=http://127.0.0.1:'+server.address().port);
console.log('仅内存账户界面预览：不发送邮件、不扣款、不操作系统；请勿输入真实密码。');
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close(()=>process.exit(0)));
