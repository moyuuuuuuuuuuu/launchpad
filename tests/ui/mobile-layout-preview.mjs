// App-native layout preview: existing demo only, no agent/native/production data.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),web=path.join(repo,'web'),design=path.join(repo,'docs/design');
const custom=new Map([['/mobile-scenes-preview.html','mobile-scenes-preview.html'],['/mobile-layout-preview.js','mobile-layout-preview.js']]);
const server=createServer(async(req,res)=>{try{if(req.method!=='GET'){res.writeHead(405);res.end();return;}const route=new URL(req.url,'http://localhost').pathname;const filename=custom.has(route)?path.join(design,custom.get(route)):path.resolve(web,'.'+route);if(!custom.has(route)&&!filename.startsWith(web+path.sep)){res.writeHead(403);res.end();return;}const bytes=await readFile(filename);res.writeHead(200,{'Content-Type':({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'})[path.extname(filename)]||'application/octet-stream','Cache-Control':'no-store'});res.end(bytes);}catch{res.writeHead(404);res.end();}});
await new Promise(resolve=>server.listen(49898,'127.0.0.1',resolve));console.log('LAYOUT_PREVIEW_URL=http://127.0.0.1:49898/mobile-scenes-preview.html');
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close(()=>process.exit(0)));
