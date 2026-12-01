import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  rm,
  readFile,
  writeFile,
  readdir,
  realpath,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createCommands, validateScenes, validateStep } from "../commands.mjs";
import { createTransfers, FILE_LIMIT, CHUNK_SIZE } from "../transfers.mjs";
import { createSwitcher } from "../switcher.mjs";
import { createAgent } from "../server.mjs";
import { validateShortcut } from "../extended-platform.mjs";
import Runner from "../../web/scene-runner.js";
const { SceneRunner } = Runner;
const temp = async (fn) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "launchpad-v040-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
const sha = (b) => createHash("sha256").update(b).digest("hex");
const settle = async () => {
  for (let n = 0; n < 8; n++) await new Promise((r) => setImmediate(r));
};
test("scene commands deduplicate concurrent requests and retry genuine failures with the same key", async () => {
  let calls = 0,
    fail = false;
  const commands = createCommands({
    platform: {
      launchApp: async () => {
        calls++;
        await new Promise((r) => setImmediate(r));
        if (fail) throw new Error("temporary");
        return { mode: "activated" };
      },
    },
    catalog: async () => [{ id: "app", name: "App" }],
    history: { add: async () => {} },
  });
  const input = {
    key: "unique-key-123456",
    step: { type: "launch", value: "app" },
  };
  await Promise.all([
    commands.execute("a", input, "A"),
    commands.execute("a", input, "A"),
  ]);
  assert.equal(calls, 1);
  assert.throws(
    () => commands.execute("a", { ...input, step: { type: "lock" } }, "A"),
    /已经用于/,
  );
  fail = true;
  await assert.rejects(commands.execute("b", input, "B"));
  fail = false;
  await commands.execute("b", input, "B");
  assert.equal(calls, 3);
  for (const step of [
    { type: "shell", value: "whoami" },
    { type: "volume", value: 101 },
    { type: "micMute", value: "true" },
    { type: "launch", value: "../../file" },
  ])
    assert.throws(() => validateStep(step));
});
test("scene backups persist typed operations, strip secrets and reject malformed or duplicate IDs", () => {
  const scene = {
    id: "scene",
    name: "Work",
    icon: "zap",
    token: "secret",
    steps: [
      {
        hostId: "mac",
        type: "launch",
        value: "app",
        label: "A",
        token: "secret",
      },
    ],
  };
  assert.ok(!JSON.stringify(validateScenes([scene])).includes("secret"));
  assert.throws(() => validateScenes([scene, scene]));
  assert.throws(() =>
    validateScenes([
      { ...scene, steps: [{ hostId: "mac", type: "wait", value: 61 }] },
    ]),
  );
});
test("scene runner pauses, retries the same key, skips failures and routes fixed host IDs", async () => {
  let failure = true;
  const calls = [],
    runner = new SceneRunner({
      execute: async (step, key) => {
        calls.push({ step, key });
        if (step.hostId === "win" && failure) throw new Error("offline");
        return { ok: true };
      },
    });
  runner.start({
    name: "Switch",
    policy: "pause",
    steps: [
      { hostId: "mac", type: "lock" },
      { hostId: "win", type: "wake" },
      { hostId: "win", type: "volume", value: 40 },
    ],
  });
  await settle();
  assert.equal(runner.job.state, "paused");
  assert.equal(runner.job.index, 1);
  assert.throws(() => runner.start({ steps: [{}] }), /停止/);
  failure = false;
  runner.retry();
  await settle();
  assert.equal(runner.job.state, "done");
  assert.equal(calls[1].key, calls[2].key);
  assert.deepEqual(
    calls.map((c) => c.step.hostId),
    ["mac", "win", "win", "win"],
  );
  failure = true;
  runner.start({
    name: "Skip",
    policy: "pause",
    steps: [
      { hostId: "win", type: "wake" },
      { hostId: "mac", type: "lock" },
    ],
  });
  await settle();
  runner.skip();
  await settle();
  assert.equal(runner.job.state, "done");
  assert.equal(runner.job.marks[0].state, "skipped");
});
test("cancelling never executes subsequent steps; reopening does not replay interrupted actions", async () => {
  let resolve,
    executed = 0;
  const runner = new SceneRunner({
    execute: async () => {
      executed++;
      await new Promise((r) => (resolve = r));
    },
  });
  runner.start({
    name: "Stop",
    steps: [
      { type: "lock", hostId: "mac" },
      { type: "wake", hostId: "win" },
    ],
  });
  runner.stop();
  resolve();
  await settle();
  assert.equal(executed, 1);
  assert.equal(runner.job.state, "cancelled");
  const restored = new SceneRunner({ execute: async () => executed++ });
  restored.restore({ ...runner.job, state: "running" });
  await settle();
  assert.equal(restored.job.state, "interrupted");
  assert.equal(executed, 1);
});
test("file uploads enforce ownership, ordering, hash and size; repeated chunks and finish are idempotent", async () =>
  temp(async (dir) => {
    const receive = path.join(dir, "received"),
      t = await createTransfers(path.join(dir, "data"), receive);
    try {
      await assert.rejects(t.begin("a", { name: "../file", size: 1 }));
      await assert.rejects(
        t.begin("a", { name: "file", size: FILE_LIMIT + 1 }),
      );
      const bytes = Buffer.from("你好 Steam \0 file"),
        up = await t.begin("a", { name: "file.txt", size: bytes.length }),
        chunk = { offset: 0, data: bytes.toString("base64") };
      assert.throws(() => t.chunk("b", up.id, chunk));
      await assert.rejects(t.chunk("a", up.id, { ...chunk, offset: 1 }));
      await t.chunk("a", up.id, chunk);
      assert.equal((await t.chunk("a", up.id, chunk)).offset, bytes.length);
      await assert.rejects(t.finish("a", up.id, { sha256: "0".repeat(64) }));
      const done = await t.finish("a", up.id, { sha256: sha(bytes) });
      assert.equal(
        (await t.finish("a", up.id, { sha256: sha(bytes) })).id,
        done.id,
      );
      assert.equal((await t.list("b")).files.length, 0);
      assert.equal((await t.list("a")).files.length, 1);
      const files = await readdir(receive);
      assert.equal(files.length, 1);
      assert.deepEqual(await readFile(path.join(receive, files[0])), bytes);
      await t.remove("a", up.id);
      assert.deepEqual(await readFile(path.join(receive, files[0])), bytes);
      const second = await t.begin("a", { name: "file.txt", size: bytes.length });
      await t.chunk("a", second.id, chunk);
      await t.finish("a", second.id, { sha256: sha(bytes) });
      assert.equal((await readdir(receive)).length, 2);
      assert.deepEqual(await readFile(path.join(receive, files[0])), bytes);
      const empty = await t.begin("a", { name: "empty", size: 0 });
      await t.finish("a", empty.id, { sha256: sha(Buffer.alloc(0)) });
    } finally {
      t.close();
    }
  }));
test("outgoing files are immutable explicit copies, support chunks and persist across restart", async () =>
  temp(async (dir) => {
    const data = path.join(dir, "data"),
      source = path.join(dir, "source.txt"),
      bytes = Buffer.alloc(CHUNK_SIZE + 5, 7);
    await writeFile(source, bytes);
    let t = await createTransfers(data, path.join(dir, "receive"));
    const [file] = await t.share([source]);
    await writeFile(source, "changed");
    const a = await t.download(file.id, 0),
      b = await t.download(file.id, a.offset);
    assert.deepEqual(
      Buffer.concat([
        Buffer.from(a.data, "base64"),
        Buffer.from(b.data, "base64"),
      ]),
      bytes,
    );
    await assert.rejects(t.download(file.id, -1));
    await assert.rejects(t.download("../source.txt", 0));
    t.close();
    t = await createTransfers(data, path.join(dir, "receive"));
    try {
      assert.equal((await t.list("any")).files[0].sha256, sha(bytes));
      await t.remove("any", file.id);
      await assert.rejects(t.download(file.id, 0));
      assert.equal(await readFile(source, "utf8"), "changed");
    } finally {
      t.close();
    }
  }));
test("shortcut validation rejects scripts, credentials and missing folders", async () =>
  temp(async (dir) => {
    for (const target of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "https://user:pass@example.com",
    ])
      await assert.rejects(validateShortcut("Name", target, "website"));
    assert.equal(
      (await validateShortcut("GitHub", "https://github.com", "website")).kind,
      "website",
    );
    assert.equal(
      (await validateShortcut("Folder", dir, "folder")).target,
      await realpath(dir),
    );
    await assert.rejects(
      validateShortcut("Missing", path.join(dir, "missing"), "folder"),
    );
  }));
function fakeWorker(commands) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  let buffer = "";
  child.stdin.on("data", (data) => {
    buffer += data;
    let i;
    while ((i = buffer.indexOf("\n")) >= 0) {
      const request = JSON.parse(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
      commands.push(request);
      child.stdout.write(JSON.stringify({ id: request.id, ok: true }) + "\n");
    }
  });
  child.stdin.on("finish", () => child.emit("exit", 0));
  return child;
}
test("app switcher scopes ownership, ignores duplicates and cancels on lease expiry", async () => {
  const commands = [],
    switcher = createSwitcher({
      spawnWorker: () => fakeWorker(commands),
      leaseMs: 40,
    });
  try {
    const { session } = await switcher.begin("a");
    await assert.rejects(switcher.begin("b"));
    assert.throws(() =>
      switcher.command("b", {
        session,
        command: "step",
        sequence: 1,
        delta: 1,
      }),
    );
    await switcher.command("a", {
      session,
      command: "step",
      sequence: 1,
      delta: 1,
    });
    await switcher.command("a", {
      session,
      command: "step",
      sequence: 1,
      delta: 1,
    });
    assert.equal(commands.filter((c) => c.command === "step").length, 1);
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(commands.at(-1).command, "cancel");
    const next = await switcher.begin("b");
    await switcher.command("b", { session: next.session, command: "commit" });
    assert.equal(commands.at(-1).command, "commit");
  } finally {
    switcher.close();
  }
});
test("switcher tolerates a heartbeat gap longer than the previous two-second lease", async () => {
  const commands=[],switcher=createSwitcher({spawnWorker:()=>fakeWorker(commands)});
  try {
    const {session}=await switcher.begin('laggy-device');
    await new Promise(resolve=>setTimeout(resolve,2300));
    await switcher.command('laggy-device',{session,command:'ping',sequence:1});
    assert.equal(commands.some(command=>command.command==='cancel'),false);
    await switcher.command('laggy-device',{session,command:'cancel'});
    assert.equal(commands.at(-1).command,'cancel');
  } finally {switcher.close();}
});

test("new HTTP routes require pairing and support backup, audio, clipboard and validated shortcuts", async () =>
  temp(async (dir) => {
    let clip = "",
      wake = 0;
    const platform = {
      system: { os: "mac", name: "Test" },
      actions: ["lock"],
      listInstalledApps: async () => [{ id: "a", name: "App" }],
      getAudio: async () => ({ available: true }),
      performAction: async () => {},
      getAudioDevices: async () => ({
        outputs: [],
        inputs: [],
        microphone: { available: false },
      }),
      setMicrophoneMuted: async (muted) => ({ muted }),
      readClipboard: async () => ({ text: clip }),
      writeClipboard: async (text) => {
        clip = text;
      },
      wakeDisplay: async () => wake++,
      launchApp: async () => ({ mode: "launched" }),
      validateShortcut,
    };
    const agent = await createAgent({
      dataDir: dir,
      receiveDir: path.join(dir, "received"),
      platform,
      discovery: false,
      pairCode: "123456",
    });
    await new Promise((r) => agent.server.listen(0, "127.0.0.1", r));
    const base = "http://127.0.0.1:" + agent.server.address().port + "/api/";
    let token;
    const call = (route, body, method = body ? "POST" : "GET") =>
      fetch(base + route, {
        method,
        headers: {
          ...(token ? { Authorization: "Bearer " + token } : {}),
          "Content-Type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    try {
      for (const route of ["audio-devices", "clipboard", "files", "scenes"])
        assert.equal((await call(route)).status, 401);
      assert.equal((await call("execute", { key: "abc" })).status, 401);
      token = (await (await call("pair", { code: "123456" })).json()).token;
      assert.equal((await call("audio-devices")).status, 200);
      await call("clipboard", { text: "中文 clipboard" });
      assert.equal(
        (await (await call("clipboard")).json()).text,
        "中文 clipboard",
      );
      await call("wake", {});
      assert.equal(wake, 1);
      const scene = {
        id: "s",
        name: "Work",
        icon: "zap",
        steps: [{ hostId: "host", type: "lock" }],
      };
      assert.equal((await call("scenes", { scenes: [scene] })).status, 200);
      assert.equal(
        (await (await call("scenes")).json()).scenes[0].name,
        "Work",
      );
      assert.equal(
        (
          await call("execute", {
            key: "long-enough-123456",
            step: { type: "shell", value: "whoami" },
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await call("apps", {
            name: "GitHub",
            path: "https://github.com",
            kind: "website",
          })
        ).status,
        200,
      );
    } finally {
      await new Promise((r) => agent.server.close(r));
    }
  }));

test("pausing an in-flight step cannot race retry or skip into duplicate parallel execution", async () => {
  let resolve,
    calls = 0;
  const runner = new SceneRunner({
    execute: async () => {
      calls++;
      if (calls === 1) await new Promise((r) => (resolve = r));
    },
  });
  runner.start({
    steps: [
      { type: "lock", hostId: "mac" },
      { type: "wake", hostId: "win" },
    ],
  });
  runner.pause();
  runner.retry();
  runner.skip();
  assert.equal(calls, 1);
  assert.equal(runner.job.index, 0);
  resolve();
  await settle();
  assert.equal(runner.job.state, "paused");
  assert.equal(runner.job.index, 1);
  runner.retry();
  await settle();
  assert.equal(calls, 2);
  assert.equal(runner.job.state, "done");
});

test("long Chinese file names stay within filesystem byte limits", async () => temp(async dir => {
  const receive=path.join(dir,"receive"),t=await createTransfers(path.join(dir,"data"),receive);
  try {const up=await t.begin("a",{name:"中文".repeat(100)+".txt",size:0});await t.finish("a",up.id,{sha256:sha(Buffer.alloc(0))});const [name]=await readdir(receive);assert.ok(Buffer.byteLength(name)<=255);assert.ok(name.endsWith(".txt"));assert.equal((await readFile(path.join(receive,name))).length,0);}finally{t.close();}
}));
