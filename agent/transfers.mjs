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
} from "node:fs/promises";
import { randomBytes, createHash } from "node:crypto";
import path from "node:path";
import os from "node:os";
export const FILE_LIMIT = 20 * 1024 * 1024,
  CHUNK_SIZE = 48 * 1024;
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
  // Interrupted uploads are private temporary files, never completed user downloads.
  for (const name of await readdir(tempDir))
    if (/^[a-f0-9]{24}\.part$/.test(name))
      await unlink(path.join(tempDir, name)).catch(() => {});
  const uploads = new Map();
  let saving = Promise.resolve(),
    sharing = Promise.resolve();
  const save = () => {
    const snapshot = JSON.stringify(records);
    saving = saving
      .catch(() => {})
      .then(() => writeFile(indexPath + ".tmp", snapshot, { mode: 0o600 }))
      .then(() => rename(indexPath + ".tmp", indexPath));
    return saving;
  };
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
  async function shareOne(source) {
    await prune();
    const info = await stat(source);
    if (!info.isFile() || info.size > FILE_LIMIT)
      fail("请选择不超过 20 MB 的普通文件");
    if (
      records
        .filter((r) => r.direction === "outgoing")
        .reduce((n, r) => n + r.size, 0) +
        info.size >
      256 * 1024 * 1024
    )
      fail("待发送文件超过 256 MB，请先移除旧文件");
    const id = randomBytes(12).toString("hex"),
      dest = path.join(outDir, id);
    try {
      await copyFile(source, dest);
      const bytes = await readFile(dest);
      if (bytes.length > FILE_LIMIT) fail("文件在选择后变大，超过 20 MB 限制");
      const record = {
        id,
        name: filename(path.basename(source)),
        size: bytes.length,
        sha256: digest(bytes),
        at: new Date().toISOString(),
        direction: "outgoing",
      };
      records.push(record);
      try {
        await save();
      } catch (error) {
        records = records.filter((r) => r !== record);
        throw error;
      }
      return metadata(record);
    } catch (e) {
      await unlink(dest).catch(() => {});
      throw e;
    }
  }
  async function discard(record) {
    uploads.delete(record.id);
    await unlink(path.join(tempDir, record.id + ".part")).catch(() => {});
  }
  const collector = setInterval(() => {
    for (const u of uploads.values())
      if (Date.now() - u.touched > 15 * 60 * 1000)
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
  return {
    receiveDir,
    share(paths) {
      if (!Array.isArray(paths) || paths.length > 10)
        throw new Error("每次最多发送 10 个文件");
      const operation = sharing
        .catch(() => {})
        .then(async () => {
          const result = [];
          for (const source of paths) result.push(await shareOne(source));
          return result;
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
    async begin(owner, input) {
      const name = filename(input.name),
        size = input.size;
      if (!Number.isSafeInteger(size) || size < 0 || size > FILE_LIMIT)
        fail("每个文件最多 20 MB");
      if (
        uploads.size >= 12 ||
        [...uploads.values()].filter((u) => u.owner === owner).length >= 3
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
        name,
        size,
        offset: 0,
        touched: Date.now(),
        queue: Promise.resolve(),
        last: null,
        done: null,
      });
      return { id, offset: 0, chunkSize: CHUNK_SIZE };
    },
    chunk(owner, id, input) {
      const u = owned(id, owner);
      return serial(u, async () => {
        if (u.done) fail("文件已完成上传");
        if (
          !Number.isSafeInteger(input.offset) ||
          input.offset < 0 ||
          typeof input.data !== "string" ||
          input.data.length > (CHUNK_SIZE * 4) / 3 ||
          !/^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
            input.data,
          )
        )
          fail("文件分片无效");
        const data = Buffer.from(input.data, "base64");
        if (!data.length || data.length > CHUNK_SIZE)
          fail("文件分片为空或过大");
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
        u.offset += data.length;
        u.touched = Date.now();
        return { offset: u.offset };
      });
    },
    finish(owner, id, input) {
      const u = owned(id, owner);
      return serial(u, async () => {
        if (u.done) return u.done;
        if (u.offset !== u.size) fail("文件尚未上传完整");
        const source = path.join(tempDir, id + ".part"),
          bytes = await readFile(source),
          sha256 = digest(bytes);
        if (typeof input.sha256 !== "string" || sha256 !== input.sha256)
          fail("文件校验失败，请重新发送");
        await mkdir(receiveDir, { recursive: true });
        const storedName = id + "-" + u.name;
        await rename(source, path.join(receiveDir, storedName));
        const record = {
          id,
          name: u.name,
          size: u.size,
          sha256,
          at: new Date().toISOString(),
          direction: "received",
          owner,
          storedName,
        };
        records.push(record);
        records = [
          ...records.filter((r) => r.direction === "outgoing"),
          ...records.filter((r) => r.direction === "received").slice(-64),
        ];
        u.done = metadata(record);
        u.touched = Date.now();
        try {
          await save();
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
    close() {
      clearInterval(collector);
      for (const u of uploads.values())
        if (!u.done) u.queue = u.queue.then(() => discard(u));
    },
  };
}
