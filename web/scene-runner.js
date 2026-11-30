(function (scope) {
  "use strict";
  class SceneRunner {
    constructor({ execute, changed = () => {}, checkpoint = () => {} }) {
      this.execute = execute;
      this.changed = changed;
      this.checkpoint = checkpoint;
      this.job = null;
      this.generation = 0;
      this.waitCancel = null;
      this.working = false;
    }
    emit() {
      this.checkpoint(this.job);
      this.changed(this.job);
    }
    start(scene) {
      if (this.busy) throw new Error("请先停止当前场景，并等待当前操作返回");
      if (!scene.steps.length) throw new Error("请添加至少一个步骤");
      const id =
        scope.crypto?.randomUUID?.() ||
        Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
      this.generation++;
      this.job = {
        id,
        scene: JSON.parse(JSON.stringify(scene)),
        index: 0,
        state: "running",
        marks: scene.steps.map(() => ({ state: "pending" })),
        started: new Date().toISOString(),
      };
      this.emit();
      void this.advance(this.generation);
    }
    async advance(generation) {
      if (
        this.working ||
        generation !== this.generation ||
        this.job?.state !== "running"
      )
        return;
      const job = this.job;
      this.working = true;
      try {
        while (
          generation === this.generation &&
          job.state === "running" &&
          job.index < job.scene.steps.length
        ) {
          const index = job.index,
            step = job.scene.steps[index];
          job.marks[index] = { state: "active" };
          this.emit();
          try {
            let result;
            if (step.type === "wait")
              await new Promise((resolve) => {
                const timer = setTimeout(() => {
                  this.waitCancel = null;
                  resolve();
                }, step.value * 1000);
                this.waitCancel = () => {
                  clearTimeout(timer);
                  resolve();
                };
              });
            else result = await this.execute(step, job.id + "-" + index);
            if (generation !== this.generation) return;
            job.marks[index] = {
              state:
                step.type === "wait" && job.state === "cancelled"
                  ? "skipped"
                  : "done",
              warning: result?.warning || "",
            };
            job.index++;
          } catch (error) {
            if (generation !== this.generation) return;
            job.marks[index] = {
              state: "failed",
              error: error.message || "步骤执行失败",
            };
            if (job.state === "running" && job.scene.policy === "skip") {
              job.marks[index].state = "skipped";
              job.index++;
            } else if (job.state === "running") job.state = "paused";
          }
          this.emit();
        }
        if (job.index >= job.scene.steps.length && job.state !== "cancelled")
          job.state = "done";
      } finally {
        this.working = false;
        this.emit();
      }
    }
    retry() {
      if (this.job?.state !== "paused" || this.working) return;
      this.job.state = "running";
      void this.advance(this.generation);
    }
    skip() {
      if (this.job?.state !== "paused" || this.working) return;
      this.job.marks[this.job.index].state = "skipped";
      this.job.index++;
      this.job.state = "running";
      this.emit();
      void this.advance(this.generation);
    }
    pause() {
      if (this.job?.state === "running") {
        this.job.state = "paused";
        this.emit();
      }
    }
    stop() {
      if (!["running", "paused"].includes(this.job?.state)) return;
      this.job.state = "cancelled";
      this.waitCancel?.();
      this.waitCancel = null;
      this.emit();
    }
    restore(job) {
      if (
        !job?.scene?.steps?.length ||
        job.scene.steps.length > 30 ||
        !Array.isArray(job.marks) ||
        job.marks.length !== job.scene.steps.length ||
        !Number.isInteger(job.index) ||
        job.index < 0 ||
        job.index > job.scene.steps.length
      )
        return;
      this.job = JSON.parse(JSON.stringify(job));
      if (["running", "paused"].includes(this.job.state)) {
        this.job.state = "interrupted";
        for (const mark of this.job.marks)
          if (mark.state === "active") mark.state = "unknown";
      }
      this.changed(this.job);
    }
    get busy() {
      return this.working || ["running", "paused"].includes(this.job?.state);
    }
  }
  scope.SceneRunner = SceneRunner;
  if (typeof module !== "undefined") module.exports = { SceneRunner };
})(typeof window !== "undefined" ? window : globalThis);
