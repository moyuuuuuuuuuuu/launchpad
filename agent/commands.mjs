import { createHash } from "node:crypto";

// Commands contain only typed operations; never accept script or command-line fragments.
export function validateStep(step) {
  if (!step || typeof step !== "object") throw new Error("操作步骤无效");
  const { type, value } = step;
  if (
    type === "launch" &&
    typeof value === "string" &&
    /^[\w.-]{1,160}$/.test(value)
  )
    return { type, value };
  if (["lock", "wake"].includes(type)) return { type };
  if (
    ["output", "input"].includes(type) &&
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 1024
  )
    return { type, value };
  if (
    type === "volume" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 100
  )
    return { type, value };
  if (type === "micMute" && typeof value === "boolean") return { type, value };
  throw new Error("操作类型或参数无效");
}
export function createCommands({ platform, catalog, history }) {
  const recent = new Map();
  async function perform(step, client) {
    const { type, value } = step;
    if (type === "launch") {
      const app = (await catalog()).find((a) => a.id === value);
      if (!app) throw new Error("应用或快捷入口已移除，请编辑场景重新选择");
      let result;
      try {
        result = await platform.launchApp(app);
      } catch (error) {
        await history
          .add({
            appId: app.id,
            name: app.name,
            status: "failure",
            mode: "failed",
            message: "场景启动失败",
            client,
          })
          .catch(() => {});
        throw error;
      }
      await history
        .add({
          appId: app.id,
          name: app.name,
          status: "success",
          mode: result?.mode || "launched",
          message: result?.warning || "",
          client,
        })
        .catch(() => {});
      return { ok: true, ...result };
    }
    if (type === "wake") await platform.wakeDisplay();
    else if (type === "lock") await platform.performAction("lock");
    else if (type === "volume") await platform.performAction("volume", value);
    else if (type === "micMute")
      return { ok: true, microphone: await platform.setMicrophoneMuted(value) };
    else return { ok: true, audio: await platform.setAudioDevice(type, value) };
    return { ok: true };
  }
  return {
    execute(owner, input, client) {
      const step = validateStep(input.step);
      if (typeof input.key !== "string" || !/^[\w-]{16,100}$/.test(input.key))
        throw new Error("执行编号无效");
      const key = owner + ":" + input.key,
        fingerprint = createHash("sha256")
          .update(JSON.stringify(step))
          .digest("hex");
      const now = Date.now();
      for (const [k, v] of recent) if (v.expires < now) recent.delete(k);
      const existing = recent.get(key);
      if (existing) {
        if (existing.fingerprint !== fingerprint)
          throw new Error("执行编号已经用于其他操作");
        return existing.promise;
      }
      if (recent.size >= 512) throw new Error("操作过于频繁，请稍后再试");
      const record = { fingerprint, expires: now + 30 * 60 * 1000 };
      record.promise = Promise.resolve()
        .then(() => perform(step, client))
        .catch((error) => {
          recent.delete(key);
          throw error;
        });
      recent.set(key, record);
      return record.promise;
    },
  };
}
export function validateScenes(value) {
  if (!Array.isArray(value) || value.length > 24)
    throw new Error("最多保存 24 个场景");
  const seen = new Set();
  return value.map((scene) => {
    if (
      !scene ||
      typeof scene.id !== "string" ||
      !/^[\w-]{1,100}$/.test(scene.id) ||
      seen.has(scene.id) ||
      typeof scene.name !== "string" ||
      !scene.name.trim() ||
      scene.name.length > 80 ||
      !Array.isArray(scene.steps) ||
      !scene.steps.length ||
      scene.steps.length > 30
    )
      throw new Error("场景配置无效");
    seen.add(scene.id);
    const steps = scene.steps.map((step) => {
      if (
        typeof step.hostId !== "string" ||
        !/^[\w-]{1,100}$/.test(step.hostId)
      )
        throw new Error("步骤缺少目标电脑");
      const validated =
        step.type === "wait" &&
        Number.isInteger(step.value) &&
        step.value >= 1 &&
        step.value <= 60
          ? { type: "wait", value: step.value }
          : validateStep(step);
      return {
        ...validated,
        hostId: step.hostId,
        label: String(step.label || "").slice(0, 160),
      };
    });
    return {
      id: scene.id,
      name: scene.name.trim(),
      icon: /^[a-z0-9-]{1,40}$/.test(scene.icon) ? scene.icon : "zap",
      policy: scene.policy === "skip" ? "skip" : "pause",
      steps,
    };
  });
}
