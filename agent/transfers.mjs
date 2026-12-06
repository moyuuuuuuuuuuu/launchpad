import {
  mkdir,
  readFile,
  writeFile,
  open,
  unlink,
  rename,
  copyFile,
  stat,
  readdir,
  statfs,
  truncate,
} from "node:fs/promises";
import { createReadStream, constants } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import path from "node:path";
import os from "node:os";
export const FILE_LIMIT = 8 * 1024 ** 3,
  CHUNK_SIZE = 512 * 1024;
export async function hashFile(file, length) {
  if (length === 0) return createHash("sha256").digest("hex");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, length === undefined ? {} : {end:length-1})) hash.update(chunk);
  return hash.digest("hex");
}
const fail = (text) => {
  throw new Error(text);
};
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
function filename(value) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 240 ||
    /[\x00-\x1f\\/]/.test(value)
  )
    fail("文件名无效");
  const cleaned = value.replace(/[<>:"|?*]/g, "_").replace(/[. ]+$/g, "");
  const candidate = path.extname(cleaned);
  const extension = Buffer.byteLength(candidate,"utf8") <= 24 ? candidate : "";
  const stem = extension ? cleaned.slice(0,-extension.length) : cleaned;
  const points = Array.from(stem).slice(0,150-Array.from(extension).length);
  // Preserve extensions and leave room for the unique prefix within NAME_MAX.
  while (Buffer.byteLength(points.join("")+extension,"utf8") > 220) points.pop();
  return (points.join("")+extension).replace(/[. ]+$/g, "") || "file";
}
export async function createTransfers(
  dataDir,
  receiveDir = path.join(os.homedir(), "Downloads", "启动台传输"),
) {
  const tempDir = path.join(dataDir, "transfers"),
    outDir = path.join(tempDir, "outbox"),
    indexPath = path.join(tempDir, "index.json");
  await mkdir(outDir, { recursive: true, mode: 0o700 });
  let records = [];
  try {
    records = JSON.parse(await readFile(indexPath, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  records = records.filter(
    (r) =>
      r &&
      /^[a-f0-9]{24}$/.test(r.id) &&
      ["outgoing", "received"].includes(r.direction),
  );
  // Computer receivers retain verified checkpoints; tablet cache has a separate lifecycle.
  const uploads = new Map(), recovered=[];
  for (const name of await readdir(tempDir)) {
    if (!/^[a-f0-9]{24}\.upload\.json$/.test(name)) continue;
    const id = name.slice(0,24);
    try {
      const u = JSON.parse(await readFile(path.join(tempDir,name),'utf8'));
      if (u.id !== id || typeof u.owner !== 'string' || !Number.isSafeInteger(u.size) || u.size<0 || u.size>FILE_LIMIT || !Array.isArray(u.parts) || Date.now()-u.touched>86400000) throw new Error('expired');
      const committed=u.commitRecord;
      if(committed&&committed.id===id&&committed.owner===u.owner&&committed.storedName===id+'-'+filename(u.name)&&(u.expectedHash===undefined||committed.sha256===u.expectedHash)){
        const destination=path.join(receiveDir,committed.storedName);
        if(await stat(destination).then(s=>s.isFile()&&s.size===u.size,()=>false)&&await hashFile(destination)===committed.sha256){if(!records.some(r=>r.id===id))records.push(committed);recovered.push(id);continue;}
      }
      await stat(path.join(tempDir,id+'.part'));
      uploads.set(id,{...u,queue:Promise.resolve(),done:null,last:null});
    } catch {
      await unlink(path.join(tempDir,name)).catch(()=>{});
      await unlink(path.join(tempDir,id+'.part')).catch(()=>{});
    }
  }
  for(const name of await readdir(tempDir)) if(/^[a-f0-9]{24}\.part$/.test(name) && !uploads.has(name.slice(0,24))) await unlink(path.join(tempDir,name)).catch(()=>{});
  async function checkpoint(u) {
    const {queue,done,last,...value}=u;
    const file=path.join(tempDir,u.id+'.upload.json');
    await writeFile(file+'.tmp',JSON.stringify(value),{mode:0o600});await rename(file+'.tmp',file);
  }
  async function inspect(u) {
    const file=path.join(tempDir,u.id+'.part'), handle=await open(file,'r');
    let offset=0;const valid=[];
    try {for(const part of u.parts){
      if(part.offset!==offset || !Number.isSafeInteger(part.size) || part.size<1 || part.size>CHUNK_SIZE)break;
      const bytes=Buffer.alloc(part.size),{bytesRead}=await handle.read(bytes,0,bytes.length,offset);
      if(bytesRead!==part.size || digest(bytes)!==part.sha256)break;
      offset+=part.size;valid.push(part);
    }} finally {await handle.close();}
    u.parts=valid;u.offset=offset;await truncate(file,offset);u.touched=Date.now();await checkpoint(u);
    return {id:u.id,offset,chunkSize:CHUNK_SIZE,prefixSha256:await hashFile(file)};
  }
  let saving = Promise.resolve(),
    sharing = Promise.resolve(),
    beginning = Promise.resolve();
  const save = () => {
    const snapshot = JSON.stringify(records);
    saving = saving
      .catch(() => {})
      .then(() => writeFile(indexPath + ".tmp", snapshot, { mode: 0o600 }))
      .then(() => rename(indexPath + ".tmp", indexPath));
    return saving;
  };
  if(recovered.length){await save();for(const id of recovered)await unlink(path.join(tempDir,id+'.upload.json')).catch(()=>{});}
  const metadata = (r) => ({
    id: r.id,
    name: r.name,
    size: r.size,
    sha256: r.sha256,
    at: r.at,
    direction: r.direction,
  });
  async function prune() {
    const expired = records.filter(
      (r) =>
        r.direction === "outgoing" && Date.now() - Date.parse(r.at) > 86400000,
    );
    for (const r of expired)
      await unlink(path.join(outDir, r.id)).catch(() => {});
    if (expired.length) {
      records = records.filter((r) => !expired.includes(r));
      await save();
    }
  }
  async function shareOne(source, pendingSize = 0) {
    await prune();
    const info = await stat(source);
    if (!info.isFile() || info.size > FILE_LIMIT)
      fail("请选择不超过 8 GB 的普通文件");
    if (
      records
        .filter((r) => r.direction === "outgoing")
        .reduce((n, r) => n + r.size, 0) +
        info.size + pendingSize >
      32 * 1024 ** 3
    )
      fail("待发送文件超过 32 GB，请先移除旧文件");
    const id = randomBytes(12).toString("hex"),
      dest = path.join(outDir, id);
    try {
      const available=await statfs(outDir);
      if(info.size+64*1024*1024>available.bavail*available.bsize)fail("电脑可用存储空间不足");
      await copyFile(source, dest);
      const copied = await stat(dest);
      if (copied.size > FILE_LIMIT) fail("文件在选择后变大，超过 8 GB 限制");
      const record = {
        id,
        name: filename(path.basename(source)),
        size: copied.size,
        sha256: await hashFile(dest),
        at: new Date().toISOString(),
        direction: "outgoing",
      };
      if(records.filter(r=>r.direction==='outgoing').reduce((n,r)=>n+r.size,0)+pendingSize+record.size>32*1024**3)fail('待发送副本总计不能超过 32 GB');
      return record;
    } catch (e) {
      await unlink(dest).catch(() => {});
      throw e;
    }
  }
  async function discard(record) {
    uploads.delete(record.id);
    await unlink(path.join(tempDir,record.id+".upload.json")).catch(()=>{});
    await unlink(path.join(tempDir, record.id + ".part")).catch(() => {});
  }
  const collector = setInterval(() => {
    for (const u of uploads.values())
      if (Date.now() - u.touched > 24 * 60 * 60 * 1000)
        u.queue = u.queue.then(() => discard(u));
  }, 60000);
  collector.unref();
  function owned(id, owner) {
    const u = uploads.get(id);
    if (!u || u.owner !== owner) fail("上传已失效，请重新选择文件");
    return u;
  }
  function serial(u, operation) {
    const next = u.queue.then(operation);
    u.queue = next.catch(() => {});
    return next;
  }
  async function receiveReady(){
    try{await mkdir(receiveDir,{recursive:true});return await statfs(receiveDir);}catch{fail('接收目录不可写，请检查下载文件夹及其权限');}
  }
  async function commitFile(source,storedName){
    const destination=path.join(receiveDir,storedName),temporary=path.join(receiveDir,'.'+storedName+'.part');
    try{await mkdir(receiveDir,{recursive:true});
      try{await rename(source,destination);}catch(error){if(error.code!=='EXDEV')throw error;try{await copyFile(source,temporary,constants.COPYFILE_EXCL);await rename(temporary,destination);await unlink(source);}finally{await unlink(temporary).catch(()=>{});}}
    }catch(error){if(error.code==='ENOSPC')fail('接收电脑存储空间不足，请清理后重试');fail('接收目录不可写，请检查下载文件夹及其权限');}
  }
  async function beginUpload(owner,input) {
      const name = filename(input.name),
        size = input.size;
      if (!Number.isSafeInteger(size) || size < 0 || size > FILE_LIMIT)
        fail("每个文件最多 8 GB");
      const deliveryId = input.deliveryId;
      if (deliveryId !== undefined && !/^[a-f0-9]{24}$/.test(deliveryId)) fail("传输任务无效");
      if (deliveryId) {
        const done = records.find(r => r.owner === owner && r.deliveryId === deliveryId);
        if (done) {
          if (done.name !== name || done.size !== size || done.sha256 !== input.sha256) fail("任务文件不一致");
          const destination=path.join(receiveDir,done.storedName);
          const exists=await stat(destination).then(s=>s.isFile()&&s.size===done.size,()=>false);
          if(exists && await hashFile(destination)===done.sha256)return {id:done.id, offset:done.size, done:metadata(done), chunkSize:CHUNK_SIZE};
          // Preserve the user's existing file/history, but never reuse a stale receipt.
          delete done.deliveryId;uploads.delete(done.id);await save();
        }
        const pending = [...uploads.values()].find(u => u.owner === owner && u.deliveryId === deliveryId);
        if (pending) {
          if (pending.name !== name || pending.size !== size || pending.expectedHash !== input.sha256) fail("任务文件不一致");
          return serial(pending,()=>inspect(pending));
        }
      }
      const destinationDisk=await receiveReady();
      const disk = await statfs(tempDir);
      const reserved = [...uploads.values()].filter(u=>!u.done).reduce((n,u)=>n+u.size-u.offset,0);
      if (size + reserved + 64*1024*1024 > Math.min(disk.bavail*disk.bsize,destinationDisk.bavail*destinationDisk.bsize)) fail("电脑可用存储空间不足");
      if (
        [...uploads.values()].filter(u=>!u.done).length >= 12 ||
        [...uploads.values()].filter((u) => u.owner === owner && !u.done).length >= 3
      )
        fail("同时上传的文件过多");
      const id = randomBytes(12).toString("hex");
      await writeFile(path.join(tempDir, id + ".part"), Buffer.alloc(0), {
        mode: 0o600,
        flag: "wx",
      });
      uploads.set(id, {
        id,
        owner,
        deliveryId,
        expectedHash: input.sha256,
        name,
        size,
        offset: 0,
        touched: Date.now(),
        queue: Promise.resolve(),
        last: null,
        done: null,
        parts: [],
      });
      try{await checkpoint(uploads.get(id));}catch(error){await discard(uploads.get(id));throw error;}
      return { id, offset: 0, chunkSize: CHUNK_SIZE, prefixSha256:digest(Buffer.alloc(0)) };
    
  }
  return {
    receiveDir,
    async prefix(id,length) {
      const r=records.find(r=>r.id===id&&r.direction==="outgoing");
      if(!r||!Number.isSafeInteger(length)||length<0||length>r.size)fail("校验位置无效");
      return hashFile(path.join(outDir,id),length);
    },
    async outgoing(id) {
      await prune();
      const r = records.find(r=>r.id===id && r.direction==="outgoing");
      if (!r) fail("待发送副本已过期或已移除，请重新选择文件");
      return metadata(r);
    },
    share(paths) {
      if (!Array.isArray(paths) || paths.length > 10)
        throw new Error("每次最多发送 10 个文件");
      const operation = sharing
        .catch(() => {})
        .then(async () => {
          const result = [];
          try {
            for (const source of paths) result.push(await shareOne(source,result.reduce((n,r)=>n+r.size,0)));
            records.push(...result);await save();return result.map(metadata);
          } catch(error) {
            records=records.filter(r=>!result.includes(r));
            for(const r of result)await unlink(path.join(outDir,r.id)).catch(()=>{});
            await save();throw error;
          }
        });
      sharing = operation;
      return operation;
    },
    async list(owner) {
      await prune();
      return {
        files: records
          .filter((r) => r.direction === "outgoing" || r.owner === owner)
          .slice(-64)
          .reverse()
          .map(metadata),
        maxSize: FILE_LIMIT,
        chunkSize: CHUNK_SIZE,
      };
    },
    begin(owner,input) {
      const operation=beginning.catch(()=>{}).then(()=>beginUpload(owner,input));
      beginning=operation;return operation;
    },
    chunk(owner, id, input) {
      const u = owned(id, owner);
      return serial(u, async () => {
        if (u.done) fail("文件已完成上传");
        if (
          !Number.isSafeInteger(input.offset) ||
          input.offset < 0 ||
          typeof input.data !== "string" ||
          input.data.length > Math.ceil(CHUNK_SIZE / 3) * 4 ||
          input.data.length % 4 !== 0 ||
          !/^[A-Za-z0-9+/]*={0,2}$/.test(input.data)
        )
          fail("文件分片无效");
        const data = Buffer.from(input.data, "base64");
        if (!data.length || data.length > CHUNK_SIZE)
          fail("文件分片为空或过大");
        if (input.offset < u.offset) {
          const existing=u.parts.find(p=>p.offset===input.offset&&p.size===data.length&&p.sha256===digest(data));
          if(!existing)fail("已有分片内容不一致");
          const handle=await open(path.join(tempDir,id+".part"),"r");
          const bytes=Buffer.alloc(data.length);
          try {const result=await handle.read(bytes,0,bytes.length,input.offset);if(result.bytesRead!==data.length||digest(bytes)!==existing.sha256)fail("已有分片校验失败");}finally{await handle.close();}
          return {offset:input.offset+data.length,existed:true};
        }
        if (
          u.last &&
          input.offset === u.last.offset &&
          digest(data) === u.last.hash
        )
          return { offset: u.offset };
        if (input.offset !== u.offset || u.offset + data.length > u.size)
          fail("文件分片顺序不一致，请重新发送");
        const handle = await open(path.join(tempDir, id + ".part"), "a");
        try {
          await handle.writeFile(data);
        } finally {
          await handle.close();
        }
        u.last = { offset: u.offset, hash: digest(data) };
        u.parts.push({offset:u.offset,size:data.length,sha256:digest(data)});
        u.offset += data.length;
        u.touched = Date.now();
        await checkpoint(u);
        return { offset: u.offset };
      });
    },
    finish(owner, id, input) {
      const u = owned(id, owner);
      return serial(u, async () => {
        if (u.done) return u.done;
        if (u.offset !== u.size) fail("文件尚未上传完整");
        const source = path.join(tempDir, id + ".part"),
          sha256 = await hashFile(source);
        if (typeof input.sha256 !== "string" || sha256 !== input.sha256 || (u.expectedHash && sha256 !== u.expectedHash))
          fail("文件校验失败，请重新发送");
        const storedName = id + "-" + u.name;
        const record = {
          id,
          name: u.name,
          size: u.size,
          sha256,
          at: new Date().toISOString(),
          direction: "received",
          owner,
          storedName,
          deliveryId: u.deliveryId,
        };
        u.commitRecord=record;await checkpoint(u);
        await commitFile(source,storedName);
        records.push(record);
        records = [
          ...records.filter((r) => r.direction === "outgoing"),
          ...records.filter((r) => r.direction === "received").slice(-1024),
        ];
        u.done = metadata(record);
        u.touched = Date.now();
        try {
          await save();
          await unlink(path.join(tempDir,id+".upload.json")).catch(()=>{});
        } catch {
          u.done.warning = "文件已接收，但传输记录保存失败";
        }
        return u.done;
      });
    },
    async download(id, offset) {
      await prune();
      const r = records.find((x) => x.id === id && x.direction === "outgoing");
      if (!r) fail("电脑端没有此待发送文件，请重新选择");
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > r.size)
        fail("下载位置无效");
      const handle = await open(path.join(outDir, id), "r");
      try {
        const bytes = Buffer.alloc(Math.min(CHUNK_SIZE, r.size - offset));
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, offset);
        return {
          data: bytes.subarray(0, bytesRead).toString("base64"),
          offset: offset + bytesRead,
          size: r.size,
          sha256: r.sha256,
        };
      } finally {
        await handle.close();
      }
    },
    async remove(owner, id) {
      const u = uploads.get(id);
      if (u && u.owner === owner) return serial(u, () => discard(u));
      const record = records.find(
        (r) => r.id === id && r.direction === "outgoing",
      );
      if (record) {
        await unlink(path.join(outDir, id)).catch(() => {});
        records = records.filter((r) => r !== record);
        await save();
      }
      return { ok: true };
    },
    async close() {
      clearInterval(collector);
      // Checkpoints are resumed after restart; collector expires them after 24 hours.
      await Promise.allSettled([sharing, beginning]);
      await Promise.allSettled([...uploads.values()].map(value => value.queue));
      await saving.catch(() => {});
    },
  };
}
