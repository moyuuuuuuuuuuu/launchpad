window.createLaunchpadFeatures = function (context) {
  "use strict";
  const {
    root,
    api: rawApi,
    device,
    devices,
    statusFor,
    current,
    save,
    render,
    toast,
    icons,
    icon,
    guardScrollClicks,
    native,
    callbacks,
    nextId,
    state,
    showView,
    isDemo,
    touch,
  } = context;
  const api = async (...args) => {
    try {
      return await rawApi(...args);
    } catch (error) {
      if (/接口不存在/.test(error.message))
        throw new Error("请先将电脑控制端更新到 0.4.0 后使用此功能");
      throw error;
    }
  };
  const $ = (s) => root.querySelector(s),
    $$ = (s) => [...root.querySelectorAll(s)],
    el = (tag, cls, text) => {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text !== undefined) n.textContent = text;
      return n;
    };
  const button = (text, fn, cls = "lp-localbutton") => {
    const b = el("button", cls, text);
    b.type = "button";
    b.addEventListener("click", fn);
    return b;
  };
  const field = (label, input) => {
    const l = el("label", "lp-field", label);
    l.append(input);
    return l;
  };
  const select = (entries, value) => {
    const n = el("select");
    for (const [id, label] of entries) {
      const o = el("option", "", label);
      o.value = id;
      n.append(o);
    }
    if (value !== undefined) n.value = value;
    return n;
  };
  const input = (value = "", type = "text") => {
    const n = el("input");
    n.type = type;
    n.value = value;
    return n;
  };
  const uid = () =>
    crypto.randomUUID?.() ||
    Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
  const types = {
    launch: ["打开应用 / 网站 / 文件夹", "app-window"],
    lock: ["锁屏", "lock-keyhole"],
    wake: ["唤醒屏幕", "sun"],
    output: ["切换声音输出", "headphones"],
    input: ["切换麦克风输入", "mic"],
    volume: ["设置音量", "volume-2"],
    micMute: ["麦克风静音状态", "mic-off"],
    wait: ["等待", "timer"],
  };
  state.scenes = Array.isArray(state.scenes)
    ? state.scenes.filter(
        (s) =>
          s &&
          typeof s.id === "string" &&
          Array.isArray(s.steps) &&
          s.steps.length <= 30 &&
          s.steps.every((step) => types[step.type]),
      )
    : [];
  let featurePage = false,
    pageMode = "scenes",
    draft = null,
    draftId = null,
    stepEditing = -1,
    dialogMode = "",
    dialogTarget = null,
    focusBefore = null,
    operationBusy = false,
    audio = null,
    loadedHost = "",
    builderGeneration = 0,
    lastAudioFetch = 0,
    audioReading = false,
    micBusy = false;
  const host = (id) => devices().find((d) => d.id === id),
    hostName = (id) => host(id)?.name || "电脑已移除";
  const home = el("section", "sf-home");
  home.innerHTML =
    '<div class="lp-sectiontitle"><h2>场景</h2></div><div id="lp-home-scenes" class="sf-scene-buttons" aria-label="快捷运行场景"></div>';
  const sceneToggle = button("", () => {
    state.mobileScenesExpanded = !state.mobileScenesExpanded;
    save();
    renderSceneToggle();
  }, "sf-scene-toggle");
  const sceneToggleLabel = el("span");
  sceneToggle.append(icon("zap"), sceneToggleLabel, icon("chevron-right"));
  sceneToggle.setAttribute("aria-controls", "lp-home-scenes");
  const newScene = button(
    "",
    () => openScenes(),
    "lp-textbutton",
  );
  newScene.classList.add("sf-scene-manage");
  newScene.append(icon("ellipsis"), el("span", "sf-scene-manage-label", "管理场景"));
  newScene.setAttribute("aria-label", "管理场景");
  newScene.title = "管理场景";
  home.firstChild.append(sceneToggle);
  const addScene = button("＋", () => editScene(null), "sf-scene-add");
  addScene.setAttribute("aria-label", "新增场景");
  home.append(addScene, newScene);
  const sceneRail = home.querySelector(".sf-scene-buttons");
  guardScrollClicks(sceneRail);
  $(".lp-header-scenes").append(home);
  const tools = el("div", "sf-tools");
  tools.setAttribute("role", "group");
  tools.setAttribute("aria-label", "快捷操作");
  for (const [name, ico, action] of [
    ["唤醒屏幕", "sun", () => single("wake")],
    ["声音设备", "audio-lines", () => openTool("audio")],
    ["麦克风静音", "mic-off", () => toggleMic()],
    ["文字剪贴板", "clipboard", () => openTool("clipboard")],
    ["文件传输", "files", () => openTool("files")],
    ["网站 / 文件夹", "folder-plus", () => openTool("shortcut")],
  ]) {
    const b = button("", action);
    b.append(icon(ico), el("span", "sf-tool-label", name));
    b.setAttribute("aria-label", name);
    b.title = name;
    if (name === "麦克风静音") b.classList.add("sf-mic-button");
    if (name === "声音设备") {
      b.classList.add("sf-audio-entry");
      b.querySelector(".sf-tool-label").textContent = "切换声音设备 →";
      $(".lp-sound-module .lp-modhead").append(b);
    } else if (name === "网站 / 文件夹") {
      b.classList.add("sf-shortcut-entry");
      $(".lp-app-sectiontitle").append(b);
    } else tools.append(b);
  }
  tools.firstElementChild.after($(".lp-actions"));
  $(".lp-system-actions").append(tools);
  const switchPad = button("", () => {}, "sf-switch-pad");
  const switchCopy = el("span", "sf-switch-copy");
  switchCopy.append(
    el("strong", "sf-switch-name", "应用切换"),
    el("span", "sf-switch-label", "按住左右滑动，切换电脑应用"),
    el("small", "", "松开确认 · 移出区域取消"),
  );
  switchPad.append(
    el("span", "sf-switch-direction sf-switch-prev", "‹"),
    icon("panels-top-left"),
    switchCopy,
    el("span", "sf-switch-direction sf-switch-next", "›"),
  );
  const positionField = el("section", "sf-switch-setting");
  const positionHead = el("div", "sf-position-head");
  positionHead.append(icon("panels-top-left"), el("strong", "", "应用切换区"));
  positionField.append(positionHead, el("p", "", "选择顺手的位置。切换区固定在屏幕边缘，滚动时也能操作。"));
  const positionChoices = el("div", "sf-switch-position");
  positionChoices.setAttribute("role", "group");
  positionChoices.setAttribute("aria-label", "应用切换区位置");
  for (const [position, label, hint] of [
    ["bottom", "固定底部", "左右滑动"], ["left", "固定左侧", "上下滑动"], ["right", "固定右侧", "上下滑动"],
  ]) {
    const choice = button("", () => {
      void finishGesture(gesture, "cancel");
      state.switcherPosition = position;
      save();
      update();
    }, "sf-position-choice");
    choice.dataset.switchPosition = position;
    choice.setAttribute("aria-label", label + "，" + hint);
    const preview = el("span", "sf-position-preview");
    preview.setAttribute("aria-hidden", "true");
    preview.append(el("span", "sf-position-preview-dock"));
    choice.append(preview, el("strong", "", label), el("small", "", hint));
    positionChoices.append(choice);
  }
  positionField.append(positionChoices, el("small", "sf-position-hint", "按住滑动选择 · 松开确认 · 移出取消"));
  $('.lp-switch-settings').append(positionField);
  const verticalSwitch = () => ["left", "right"].includes(state.switcherPosition);
  const switchHint = () => verticalSwitch() ? "按住上下滑动，切换电脑应用" : "按住左右滑动，切换电脑应用";
  switchPad.setAttribute(
    "aria-label",
    "电脑应用切换，按住左右滑动，松开确认；键盘按左右键选择，回车确认，Escape 取消",
  );
  $(".lp-homeview").append(switchPad);
  let gesture = null;
  function switchLabel(text) {
    switchPad.querySelector(".sf-switch-label").textContent = text;
  }
  async function finishGesture(g, command) {
    if (!g || g.ending) return;
    g.ending = command;
    clearInterval(g.heartbeat);
    try {
      await g.ready;
      await g.queue.catch(() => {});
      if (command === "commit" && g.session) {
        while (g.sent !== g.desired) {
          const delta = Math.max(-5, Math.min(5, g.desired - g.sent));
          await enqueue(g, "step", delta);
          g.sent += delta;
        }
      }
      if (g.session)
        await api(
          "switcher",
          "POST",
          { session: g.session, command },
          g.target,
        );
    } catch (error) {
      toast(error.message, "error");
    } finally {
      if (gesture === g) {
        gesture = null;
        switchPad.classList.remove("sf-held");
        switchLabel(switchHint());
      }
    }
  }
  function enqueue(g, command, delta) {
    g.queue = g.queue.then(async () => {
      if (!g.session) return;
      return api(
        "switcher",
        "POST",
        { session: g.session, command, delta, sequence: ++g.sequence },
        g.target,
      );
    });
    return g.queue;
  }
  function flushGesture(g) {
    if (g.flushing || g.ending || !g.session) return;
    g.flushing = true;
    (async () => {
      try {
        while (!g.ending && g.sent !== g.desired) {
          const delta = Math.max(-5, Math.min(5, g.desired - g.sent));
          await enqueue(g, "step", delta);
          g.sent += delta;
        }
      } catch (error) {
        toast(error.message, "error");
        void finishGesture(g, "cancel");
      } finally {
        g.flushing = false;
      }
    })();
  }
  function beginGesture(x = 0) {
    if (gesture) return gesture;
    const target = device();
    if (!target || isDemo()) {
      toast(isDemo() ? "演示模式不切换真实电脑" : "请先连接电脑", "info");
      return null;
    }
    const g = {
      target,
      startX: x,
      vertical: verticalSwitch(),
      desired: 0,
      sent: 0,
      session: null,
      sequence: 0,
      queue: Promise.resolve(),
      ending: null,
      flushing: false,
    };
    gesture = g;
    switchPad.classList.add("sf-held");
    switchLabel("正在打开 " + target.name + " 的应用切换器…");
    g.ready = api("switcher", "POST", { command: "begin" }, target)
      .then((result) => {
        g.session = result.session;
        if (g.ending) return;
        switchLabel((g.vertical ? "上下" : "左右") + "滑动选择 · 松开确认");
        flushGesture(g);
        g.heartbeat = setInterval(() => {
          if (g.ending || g.flushing || g.pinging) return;
          g.pinging = true;
          enqueue(g, "ping").catch(() => finishGesture(g, "cancel")).finally(() => { g.pinging = false; });
        }, 500);
      })
      .catch((error) => {
        if (gesture === g) {
          gesture = null;
          switchPad.classList.remove("sf-held");
          switchLabel(switchHint());
        }
        toast(error.message, "error");
      });
    return g;
  }
  switchPad.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const g = beginGesture(verticalSwitch() ? e.clientY : e.clientX);
    if (g) {
      g.pointer = e.pointerId;
      switchPad.setPointerCapture(e.pointerId);
    }
  });
  switchPad.addEventListener("pointermove", (e) => {
    const g = gesture;
    if (!g || g.pointer !== e.pointerId) return;
    e.preventDefault();
    g.desired = Math.max(
      -30,
      Math.min(30, Math.trunc(((g.vertical ? e.clientY : e.clientX) - g.startX) / 40)),
    );
    flushGesture(g);
  });
  switchPad.addEventListener("pointerup", (e) => {
    const g = gesture;
    if (!g || g.pointer !== e.pointerId) return;
    const box = switchPad.getBoundingClientRect();
    const inside =
      e.clientX >= box.left &&
      e.clientX <= box.right &&
      e.clientY >= box.top &&
      e.clientY <= box.bottom;
    void finishGesture(g, inside ? "commit" : "cancel");
  });
  switchPad.addEventListener("pointercancel", () =>
    finishGesture(gesture, "cancel"),
  );
  switchPad.addEventListener("lostpointercapture", () => {
    if (gesture && !gesture.ending) void finishGesture(gesture, "cancel");
  });
  switchPad.addEventListener("keydown", (e) => {
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
      e.preventDefault();
      const g = gesture || beginGesture();
      if (g) {
        g.desired += ["ArrowLeft", "ArrowUp"].includes(e.key) ? -1 : 1;
        flushGesture(g);
      }
    } else if (e.key === "Enter" || e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      void finishGesture(gesture, e.key === "Enter" ? "commit" : "cancel");
    }
  });
  switchPad.addEventListener("blur", () => {
    if (gesture?.pointer === undefined) void finishGesture(gesture, "cancel");
  });
  const page = el("section", "lp-page sf-page");
  page.hidden = true;
  $(".lp-foot").before(page);
  const overlay = el("div", "sf-overlay");
  overlay.hidden = true;
  const dialog = el("section", "sf-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "sf-title");
  overlay.append(dialog);
  root.append(overlay);
  function openPage(mode) {
    featurePage = true;
    pageMode = mode;
    $$(".lp-homeview,.lp-inner>.lp-page").forEach(
      (n) => (n.hidden = n !== page),
    );
    page.hidden = false;
    page.dataset.mode = mode;
    root.dataset.view = "scenes";
    $(".lp-brandtitle").textContent = "启动台";
    $$("[data-view]").forEach((n) =>
      n.dataset.view === "scenes"
        ? n.setAttribute("aria-current", "page")
        : n.removeAttribute("aria-current"),
    );
    touch();
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  function hidePage() {
    featurePage = false;
    page.hidden = true;
  }
  function header(title, subtitle) {
    page.replaceChildren();
    const back = button("返回启动台", () => showView("home"), "lp-back");
    back.prepend(icon("chevron-left"));
    const head = el("div", "sf-page-head"),
      copy = el("div");
    copy.append(el("p", "lp-eyebrow", pageMode === "editor" ? "SCENE EDITOR" : "AUTOMATION"), el("h1", "", title), el("p", "lp-pagedescription", subtitle));
    head.append(copy);
    page.append(back, head);
    return head;
  }
  function labelStep(step) {
    const name = types[step.type]?.[0] || "未知操作";
    if (step.type === "launch") return step.label || "打开快捷入口";
    if (step.type === "micMute")
      return step.value ? "麦克风静音" : "取消麦克风静音";
    if (step.type === "volume") return "系统音量 · " + step.value + "%";
    if (step.type === "wait") return "等待 " + step.value + " 秒";
    if (["output", "input"].includes(step.type))
      return name + " · " + (step.label || "指定设备");
    return name;
  }
  function card(scene) {
    const a = el("article", "sf-scene"),
      top = el("div", "sf-row"),
      art = el("span", "sf-art");
    art.append(icon(scene.icon || "zap"));
    const more = button("", () => editScene(scene), "sf-more");
    more.setAttribute("aria-label", "编辑 " + scene.name);
    more.append(icon("ellipsis"));
    top.append(el("small", "sf-scene-number", String(state.scenes.indexOf(scene) + 1).padStart(2, "0")), art, more);
    const name = el("h3", "", scene.name),
      description = el(
        "p",
        "sf-description",
        scene.steps.slice(0, 2).map(labelStep).join(" → "),
      );
    const go = button("", () => startScene(scene), "sf-run");
    go.append(
      el(
        "small",
        "",
        new Set(scene.steps.map((s) => s.hostId)).size +
          " 台电脑 · " +
          scene.steps.length +
          " 步",
      ),
      el("span", "", "运行"),
    );
    go.lastChild.append(icon("play"));
    const hosts = el("div", "sf-scene-hosts");
    for (const id of new Set(scene.steps.map((s) => s.hostId))) {
      const badge = el("small", "sf-host-label", hostName(id));
      badge.dataset.host = id;
      hosts.append(badge);
    }
    a.title = [...new Set(scene.steps.map(s => hostName(s.hostId)))].join(' · ');
    go.disabled = runner.busy;
    const footer = el("div", "sf-card-footer");
    const copy = button("复制", () => {
      if (state.scenes.length >= 24) return toast("最多保存 24 个场景", "warning");
      const duplicate = structuredClone(scene); duplicate.id = uid(); duplicate.name = (scene.name + " 副本").slice(0, 80);
      state.scenes.push(duplicate); save(); renderHome(); openScenes();
    }, "lp-textbutton");
    footer.append(copy, button("编辑", () => editScene(scene), "lp-textbutton"), go);
    a.append(top, name, description, hosts, footer);
    return a;
  }
  function cards(container) {
    container.replaceChildren();
    if (!state.scenes.length) {
      const empty = el("div", "sf-empty");
      empty.append(
        el("p", "", "还没有场景"),
        el("small", "", "把打开应用、声音设置和切换电脑安排在一起。"),
        button("创建第一个场景", () => editScene(null)),
      );
      container.append(empty);
    } else state.scenes.forEach((s) => container.append(card(s)));
  }
  function renderHome() {
    home.hidden = !devices().length;
    renderSceneToggle();
    const shortcuts = home.querySelector(".sf-scene-buttons");
    shortcuts.replaceChildren();
    for (const scene of state.scenes) {
      const shortcut = button("", () => startScene(scene), "sf-scene-shortcut");
      shortcut.setAttribute("aria-label", "运行场景：" + scene.name);
      shortcut.title = scene.name;
      shortcut.append(icon(scene.icon || "zap"), el("span", "sf-scene-label", scene.name));
      shortcut.disabled = runner.busy;
      shortcuts.append(shortcut);
    }
    update();
    icons();
  }
  function renderSceneToggle() {
    const expanded = !!state.mobileScenesExpanded;
    home.dataset.expanded = String(expanded);
    sceneToggle.setAttribute("aria-expanded", String(expanded));
    sceneToggle.setAttribute("aria-label", (expanded ? "收起" : "展开") + "场景（" + state.scenes.length + "个）");
    sceneToggleLabel.textContent = "场景 · " + state.scenes.length;
  }
  function openScenes() {
    openPage("scenes");
    const head = header("把一连串操作，变成一次点击。", "组合应用、系统操作和声音设置，创建属于你的工作流程。");
    head.append(
      button("＋ 新建场景", () => editScene(null), "lp-localbutton primary"),
    );
    if (runner.job) {
      const resume = button(
        (runner.busy ? "查看正在执行的场景" : "查看上次执行") +
          " · " +
          runner.job.scene.name,
        () => showRun(),
        "sf-current-run",
      );
      page.append(resume);
    }
    const backupControls = el("div", "sf-row sf-backup-controls");
    backupControls.append(button("备份到当前电脑", () => backup(true)), button("从当前电脑导入", restoreBackup));
    page.append(backupControls);
    const grid = el("div", "sf-cards");
    cards(grid);
    page.append(
      grid,
      el(
        "p",
        "lp-note",
        "每一步可以指定不同电脑。场景在本机保存，并可备份到当前电脑。",
      ),
    );
    icons();
  }
  function syncDraft() {
    if (!draft) return;
    draft.name = $(".sf-scene-name")?.value.trim() || draft.name;
    draft.icon = $(".sf-scene-icon")?.value || draft.icon;
    draft.policy = $(".sf-scene-policy")?.value || draft.policy;
  }
  function editScene(scene) {
    if (!devices().length) {
      toast("请先配对一台电脑", "warning");
      return;
    }
    draft = scene
      ? structuredClone(scene)
      : {
          id: uid(),
          name: "我的新场景",
          icon: "zap",
          policy: "pause",
          steps: [],
        };
    draftId = scene?.id || null;
    openPage("editor");
    drawEditor();
  }
  function drawEditor() {
    const head = header(
      draft.name,
      "选择目标设备并按顺序编排动作。",
    );
    const actions = el("div", "sf-row");
    actions.append(
      button("试运行", () => {
        syncDraft();
        if (validateDraft()) startScene(draft);
      }),
    );
    head.append(actions);
    const grid = el("div", "sf-editor-grid"),
      meta = el("aside", "sf-meta"),
      content = el("div", "sf-step-panel");
    const name = input(draft.name);
    name.className = "sf-scene-name";
    name.maxLength = 80;
    const symbol = select(
      [
        ["zap", "闪电"],
        ["gamepad-2", "游戏手柄"],
        ["code-xml", "开发工作"],
        ["clapperboard", "电影"],
        ["coffee", "休息"],
      ],
      draft.icon,
    );
    symbol.className = "sf-scene-icon";
    const policy = select(
      [
        ["pause", "暂停，等待我处理"],
        ["skip", "跳过，继续执行"],
      ],
      draft.policy,
    );
    policy.className = "sf-scene-policy";
    meta.append(
      field("场景名称", name),
      field("图标", symbol),
      field("步骤失败时", policy),
    );
    const summary = el("div", "sf-summary");
    summary.append(
      el("small", "", "涉及设备"),
      el(
        "p",
        "",
        [...new Set(draft.steps.map((s) => hostName(s.hostId)))].join(" → ") ||
          "添加步骤后显示",
      ),
      el("small", "", draft.steps.length + " 个步骤 · 顺序执行"),
    );
    meta.append(summary);
    if (draftId) {
      meta.append(
        button("复制场景", () => {
          syncDraft();
          draft.id = uid();
          draft.name += " 副本";
          draftId = null;
          drawEditor();
        }),
        button(
          "删除此场景",
          () => {
            state.scenes = state.scenes.filter((s) => s.id !== draftId);
            save();
            openScenes();
          },
          "lp-textbutton sf-danger",
        ),
      );
    }
    const stepHeader = el("div", "sf-step-heading"), stepHeading = el("div");
    stepHeading.append(el("p", "lp-eyebrow", "ACTION SEQUENCE"), el("h2", "", "场景步骤"));
    stepHeader.append(stepHeading, button("＋ 添加操作", () => openBuilder(-1), "lp-localbutton sf-add"));
    content.append(stepHeader);
    const steps = el("div", "sf-steps");
    draft.steps.forEach((step, i) => {
      const row = el("div", "sf-step");
      row.draggable = true;
      row.dataset.index = i;
      const number = el("span", "sf-step-number", String(i + 1).padStart(2, "0"));
      const main = button("", () => openBuilder(i), "sf-step-main");
      main.append(
        el("span", "", labelStep(step)),
        el("small", "", hostName(step.hostId)),
      );
      const controls = el("div", "sf-step-controls");
      for (const [ico, delta, label] of [
        ["arrow-up", -1, "上移"],
        ["arrow-down", 1, "下移"],
      ]) {
        const b = button(
          "",
          () => {
            syncDraft();
            moveStep(i, i + delta);
          },
          "sf-icon",
        );
        b.append(icon(ico));
        b.setAttribute("aria-label", label + "第" + (i + 1) + "步");
        b.disabled = i + delta < 0 || i + delta >= draft.steps.length;
        controls.append(b);
      }
      const remove = button(
        "",
        () => {
          syncDraft();
          draft.steps.splice(i, 1);
          drawEditor();
        },
        "sf-icon",
      );
      remove.append(icon("x"));
      remove.setAttribute("aria-label", "删除第" + (i + 1) + "步");
      controls.append(remove);
      row.append(number, main, controls);
      steps.append(row);
    });
    let dragged = -1;
    steps.addEventListener("dragstart", (e) => {
      const row = e.target.closest(".sf-step");
      if (!row) return;
      syncDraft();
      dragged = Number(row.dataset.index);
      e.dataTransfer.setData("text/plain", String(dragged));
    });
    steps.addEventListener("dragover", (e) => e.preventDefault());
    steps.addEventListener("drop", (e) => {
      e.preventDefault();
      const row = e.target.closest(".sf-step");
      if (row && dragged >= 0) moveStep(dragged, Number(row.dataset.index));
      dragged = -1;
    });
    if (!draft.steps.length)
      steps.append(el("p", "sf-empty", "添加第一个操作，开始安排你的场景。"));
    content.append(
      steps,
      button("保存场景", saveScene, "lp-localbutton primary sf-save-scene"),
      el(
        "p",
        "lp-note",
        "唤醒只点亮屏幕，电脑仍保持锁定。停止执行只取消后续步骤。",
      ),
    );
    grid.append(meta, content);
    page.append(grid);
    icons();
  }
  function moveStep(from, to) {
    if (to < 0 || to >= draft.steps.length) return;
    draft.steps.splice(to, 0, draft.steps.splice(from, 1)[0]);
    drawEditor();
  }
  function validateDraft() {
    if (!draft.name.trim() || draft.name.length > 80) {
      toast("请填写 1–80 字的场景名称", "warning");
      return false;
    }
    if (!draft.steps.length) {
      toast("请添加至少一个步骤", "warning");
      return false;
    }
    return true;
  }
  function saveScene() {
    syncDraft();
    if (!validateDraft()) return;
    if (!draftId && state.scenes.length >= 24) {
      toast("最多保存 24 个场景", "warning");
      return;
    }
    state.scenes = [
      ...state.scenes.filter((s) => s.id !== draftId),
      structuredClone(draft),
    ];
    save();
    renderHome();
    openScenes();
    toast("场景已保存");
  }
  async function backup(showNotice = false) {
    if (isDemo()) return;
    const d = device();
    if (!d) return;
    try {
      await api("scenes", "POST", { scenes: state.scenes }, d);
      if (showNotice) toast("已备份到 " + d.name);
    } catch (error) {
      if (showNotice) toast(error.message, "error");
    }
  }
  async function restoreBackup() {
    const d = device();
    if (!d || isDemo()) return;
    try {
      const result = await api("scenes", "GET", undefined, d);
      const merged = new Map(state.scenes.map((s) => [s.id, s]));
      for (const s of result.scenes || [])
        if (!merged.has(s.id)) merged.set(s.id, s);
      if (merged.size > 24)
        throw new Error("合并后超过 24 个场景，请先移除部分场景");
      state.scenes = [...merged.values()];
      save();
      renderHome();
      openScenes();
      toast("已导入缺少的场景，同名编号的本机配置保留");
    } catch (error) {
      toast(error.message, "error");
    }
  }
  function nativeCall(method, args = [], timeout = 120000) {
    return new Promise((resolve, reject) => {
      if (!native?.[method]) {
        reject(new Error("请更新 Android 客户端后使用此功能"));
        return;
      }
      const id = "feature-" + nextId(),
        timer = setTimeout(() => {
          callbacks.delete(id);
          reject(new Error("本机操作超时，请重试"));
        }, timeout);
      callbacks.set(id, { resolve, reject, timer });
      native[method](id, ...args);
    });
  }
  function modal(title, mode) {
    closeDialog();
    dialogMode = mode;
    focusBefore = document.activeElement;
    overlay.hidden = false;
    document.documentElement.classList.add("lp-feature-modal");
    $(".lp-inner").inert = true;
    dialog.replaceChildren();
    const head = el("div", "sf-dialog-head"),
      heading = el("h2", "", title);
    heading.id = "sf-title";
    const close = button("", closeDialog, "sf-icon");
    close.append(icon("x"));
    close.setAttribute("aria-label", "关闭");
    head.append(heading, close);
    const body = el("div", "sf-dialog-body");
    dialog.append(head, body);
    close.focus({ preventScroll: true });
    icons();
    touch();
    return body;
  }
  function closeDialog() {
    if (operationBusy) {
      toast("正在传输，请先等待完成或取消", "warning");
      return;
    }
    overlay.hidden = true;
    document.documentElement.classList.remove("lp-feature-modal");
    dialogMode = "";
    builderGeneration++;
    $(".lp-inner").inert = false;
    if (focusBefore?.isConnected) focusBefore.focus({ preventScroll: true });
    dialogTarget = null;
  }
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeDialog();
  });
  overlay.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeDialog();
    }
    if (e.key === "Tab") {
      const nodes = [
        ...dialog.querySelectorAll("button,input,select,textarea"),
      ].filter((n) => !n.disabled && !n.closest("[hidden]"));
      const first = nodes[0],
        last = nodes.at(-1);
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    }
  });
  async function openBuilder(index) {
    syncDraft();
    if (index < 0 && draft.steps.length >= 30) {
      toast("每个场景最多 30 步", "warning");
      return;
    }
    stepEditing = index;
    const step = draft.steps[index],
      body = modal(index < 0 ? "添加操作" : "编辑操作", "builder");
    const target = select(
        devices().map((d) => [d.id, d.name]),
        step?.hostId || device()?.id,
      ),
      type = select(
        Object.entries(types).map(([id, [name]]) => [id, name]),
        step?.type || "launch",
      ),
      valueWrap = el("div"),
      status = el("p", "lp-note");
    body.append(
      field("目标电脑", target),
      field("操作", type),
      valueWrap,
      status,
    );
    let valueControl = null;
    async function values() {
      const generation = ++builderGeneration;
      valueWrap.replaceChildren();
      status.textContent = "";
      const selected = type.value,
        d = host(target.value);
      valueControl = null;
      if (["lock", "wake"].includes(selected)) return;
      if (selected === "volume" || selected === "wait") {
        valueControl = input(
          step?.type === selected ? step.value : selected === "wait" ? 3 : 40,
          "number",
        );
        valueControl.min = selected === "wait" ? 1 : 0;
        valueControl.max = selected === "wait" ? 60 : 100;
        valueWrap.append(
          field(selected === "wait" ? "等待秒数" : "系统音量 %", valueControl),
        );
        return;
      }
      if (selected === "micMute") {
        valueControl = select(
          [
            ["true", "静音"],
            ["false", "取消静音"],
          ],
          String(step?.value ?? true),
        );
        valueWrap.append(field("麦克风状态", valueControl));
        return;
      }
      status.textContent = "正在读取 " + d.name + "…";
      try {
        let entries;
        if (selected === "launch") {
          const list = isDemo()
            ? { apps: d.apps }
            : await api("apps", "GET", undefined, d);
          entries = list.apps.map((a) => [a.id, a.name]);
        } else {
          const snapshot = isDemo()
            ? demoAudio()
            : await api("audio-devices", "GET", undefined, d);
          entries = (
            selected === "input" ? snapshot.inputs : snapshot.outputs
          ).map((a) => [a.id, a.name]);
        }
        if (generation !== builderGeneration || dialogMode !== "builder")
          return;
        if (!entries.length) throw new Error("没有可选内容，请先在电脑端配置");
        valueControl = select(
          entries,
          step?.type === selected && step.hostId === target.value
            ? step.value
            : entries[0][0],
        );
        valueWrap.append(
          field(
            selected === "launch" ? "应用或快捷入口" : "声音设备",
            valueControl,
          ),
        );
        status.textContent = "";
      } catch (error) {
        if (generation === builderGeneration)
          status.textContent = error.message;
      }
    }
    type.addEventListener("change", values);
    target.addEventListener("change", values);
    const add = button(
      index < 0 ? "加入步骤" : "保存步骤",
      () => {
        if (!valueControl && !["lock", "wake"].includes(type.value)) {
          toast("请先选择完整的操作内容", "warning");
          return;
        }
        let value = valueControl?.value;
        if (["volume", "wait"].includes(type.value)) {
          value = Number(value);
          if (
            !Number.isInteger(value) ||
            value < Number(valueControl.min) ||
            value > Number(valueControl.max)
          ) {
            toast("请填写范围内的整数", "warning");
            return;
          }
        }
        if (type.value === "micMute") value = value === "true";
        const next = {
          hostId: target.value,
          type: type.value,
          ...(value !== undefined ? { value } : {}),
          label: ["launch", "input", "output"].includes(type.value)
            ? valueControl.selectedOptions[0].textContent
            : "",
        };
        if (stepEditing < 0) draft.steps.push(next);
        else draft.steps[stepEditing] = next;
        closeDialog();
        drawEditor();
      },
      "lp-localbutton primary",
    );
    body.append(add);
    await values();
    icons();
  }
  const runner = new SceneRunner({
    execute: async (step, key) => {
      const d = host(step.hostId);
      if (!d) throw new Error("目标电脑已移除，请编辑场景");
      if (isDemo()) {
        await new Promise((r) => setTimeout(r, 700));
        return { ok: true };
      }
      return api(
        "execute",
        "POST",
        { step: { type: step.type, value: step.value }, key },
        d,
      );
    },
    checkpoint: (job) => {
      state.sceneJob = job;
      save();
    },
    changed: () => {
      if (featurePage && pageMode === "run") drawRun();
      renderHome();
    },
  });
  if (state.sceneJob) runner.restore(state.sceneJob);
  function startScene(scene) {
    try {
      runner.start(scene);
      showRun();
    } catch (error) {
      toast(error.message, "warning");
    }
  }
  function showRun() {
    openPage("run");
    drawRun();
  }
  function drawRun() {
    const job = runner.job;
    if (!job) return openScenes();
    header(job.scene.name, "场景执行");
    const region = el("div", "sf-run-region"),
      count = job.marks.filter((m) =>
        ["done", "skipped"].includes(m.state),
      ).length;
    const status = el(
      "p",
      "sf-run-state",
      {
        running: "正在执行 · " + (job.index + 1) + "/" + job.scene.steps.length,
        paused: "已暂停 · 等待处理",
        done: "执行完成",
        cancelled: "已停止 · 后续步骤未执行",
        interrupted: "上次执行已中断，请检查电脑状态",
      }[job.state],
    );
    status.setAttribute("role", "status");
    const progress = el("progress", "sf-progress");
    progress.max = job.scene.steps.length;
    progress.value = count;
    progress.setAttribute("aria-label", "场景执行进度");
    region.append(status, progress);
    job.scene.steps.forEach((step, i) => {
      const mark = job.marks[i],
        row = el("div", "sf-step");
      row.dataset.status = mark.state;
      const number = el("span", "sf-step-number");
      if (["done", "active", "failed", "skipped"].includes(mark.state)) {
        number.append(
          icon(
            {
              done: "check",
              active: "loader-circle",
              failed: "circle-alert",
              skipped: "minus",
            }[mark.state],
          ),
        );
        if (mark.state === "active") number.classList.add("sf-spin");
      } else number.textContent = i + 1;
      const copy = el("div");
      copy.append(
        el("p", "", labelStep(step)),
        el(
          "small",
          "",
          hostName(step.hostId) +
            " · " +
            {
              pending: "等待中",
              active: "执行中",
              done: "已完成",
              failed: "失败",
              skipped: "已跳过",
              unknown: "结果待确认",
            }[mark.state],
        ),
      );
      if (mark.error) copy.append(el("p", "sf-error", mark.error));
      if (mark.warning) copy.append(el("p", "lp-note", mark.warning));
      row.append(number, copy);
      region.append(row);
    });
    const controls = el("div", "sf-row sf-run-controls");
    if (job.state === "paused")
      controls.append(
        button("停止", () => runner.stop()),
        button("跳过这步", () => runner.skip()),
        button("重试", () => runner.retry(), "lp-localbutton primary"),
      );
    else if (job.state === "running")
      controls.append(button("停止后续步骤", () => runner.stop()));
    else
      controls.append(
        button("返回场景", openScenes),
        button(
          "再次运行",
          () => startScene(job.scene),
          "lp-localbutton primary",
        ),
      );
    if (job.state === "paused" && runner.working) {
      controls
        .querySelectorAll("button")
        .forEach((b) => (b.disabled = b.textContent !== "停止"));
      controls.prepend(el("small", "", "正在等待当前操作返回…"));
    }
    region.append(
      controls,
      el(
        "p",
        "lp-note",
        "执行期间请让启动台保持前台。切入后台会暂停；重新打开应用不会自动重放中断的步骤。",
      ),
    );
    page.append(region);
    icons();
  }
  function update() {
    const position = ["left", "right"].includes(state.switcherPosition) ? state.switcherPosition : "bottom";
    root.dataset.switcherPosition = position;
    positionChoices.querySelectorAll("button").forEach(choice => choice.setAttribute("aria-pressed", String(choice.dataset.switchPosition === position)));
    switchPad.setAttribute("aria-label", "电脑应用切换，" + switchHint() + "，松开确认；方向键选择，回车确认，Escape 取消");
    if (!gesture) switchLabel(switchHint());
    if (gesture && gesture.target.id !== device()?.id)
      void finishGesture(gesture, "cancel");
    switchPad.disabled = !device() || (!isDemo() && !current().online);
    $$(".sf-tools button, .sf-audio-entry, .sf-shortcut-entry")
      .forEach(
        (b) => (b.disabled = !device() || (!isDemo() && !current().online)),
      );
    const mic = tools.querySelector(".sf-mic-button");
    mic.setAttribute("aria-pressed", String(!!audio?.microphone?.muted));
    const micLabel = audio?.microphone?.muted ? "取消麦克风静音" : "麦克风静音";
    mic.querySelector(".sf-tool-label").textContent = micLabel;
    mic.setAttribute("aria-label", micLabel);
    mic.title = micLabel;
    if (loadedHost !== device()?.id) {
      loadedHost = device()?.id;
      audio = null;
      lastAudioFetch = 0;
    }
    $('.lp-output-name').textContent = audio?.outputs?.find(o => o.selected)?.name || device()?.name || '当前电脑';
    mic.disabled = mic.disabled || micBusy;
    $$(".sf-host-label").forEach((b) => {
      b.textContent = hostName(b.dataset.host);
      b.dataset.online = String(!!statusFor?.(b.dataset.host)?.online);
    });
    if (
      device() &&
      current().online &&
      !isDemo() &&
      !document.hidden &&
      !audioReading &&
      Date.now() - lastAudioFetch > 30000
    ) {
      audioReading = true;
      lastAudioFetch = Date.now();
      fetchAudio(device())
        .catch(() => {})
        .finally(() => (audioReading = false));
    }
  }
  function demoAudio() {
    return {
      outputs: [
        { id: "headphone", name: "耳机", selected: true },
        { id: "speaker", name: "桌面音箱" },
      ],
      inputs: [{ id: "mic", name: "麦克风", selected: true }],
      microphone: { available: true, muted: false },
    };
  }
  async function fetchAudio(d) {
    const result = isDemo()
      ? demoAudio()
      : await api("audio-devices", "GET", undefined, d);
    if (device()?.id === d.id) {
      audio = result;
      update();
    }
    return result;
  }
  async function toggleMic() {
    const d = device();
    if (!d || micBusy) return;
    micBusy = true;
    const b = tools.querySelector(".sf-mic-button");
    b.disabled = true;
    try {
      const snapshot = await fetchAudio(d);
      if (!snapshot.microphone?.available)
        throw new Error("当前麦克风不支持系统静音");
      const muted = !snapshot.microphone.muted;
      const microphone = isDemo()
        ? { ...snapshot.microphone, muted }
        : await api("microphone", "POST", { muted }, d);
      if (device()?.id === d.id) {
        audio = { ...snapshot, microphone };
        update();
      }
      toast(muted ? "电脑麦克风已静音" : "电脑麦克风已取消静音");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      micBusy = false;
      update();
    }
  }
  async function single(endpoint) {
    const d = device();
    if (!d) return;
    try {
      if (!isDemo()) await api(endpoint, "POST", {}, d);
      toast("已请求唤醒 " + d.name + " 的屏幕");
    } catch (error) {
      toast(error.message, "error");
    }
  }
  async function openTool(mode) {
    const d = device();
    if (!d) return;
    const body = modal(
      {
        audio: "声音设备",
        clipboard: "双向文字剪贴板",
        files: "文件传输",
        shortcut: "添加网站 / 文件夹",
      }[mode],
      mode,
    );
    dialogTarget = d;
    body.append(el("p", "lp-note", d.name + " · 操作固定发送给这台电脑"));
    if (mode === "audio") return audioPanel(body, d);
    if (mode === "clipboard") return clipboardPanel(body, d);
    if (mode === "files") return filesPanel(body, d);
    return shortcutPanel(body, d);
  }
  async function audioPanel(body, d) {
    const status = el("p", "lp-note", "正在读取声音设备…");
    body.append(status);
    try {
      const snapshot = await fetchAudio(d);
      if (dialogMode !== "audio" || dialogTarget?.id !== d.id) return;
      status.remove();
      for (const [direction, label, list] of [
        ["output", "声音输出", snapshot.outputs],
        ["input", "麦克风输入", snapshot.inputs],
      ]) {
        const picker = select(
          list.map((x) => [x.id, x.name]),
          list.find((x) => x.selected)?.id,
        );
        picker.disabled = !list.length;
        picker.addEventListener("change", async () => {
          picker.disabled = true;
          try {
            if (!isDemo())
              await api(
                "audio-devices",
                "POST",
                { direction, id: picker.value },
                d,
              );
            toast("已切换" + label);
            closeDialog();
            openTool("audio");
          } catch (error) {
            toast(error.message, "error");
            picker.disabled = false;
          }
        });
        body.append(field(label, picker));
      }
      const microphone = snapshot.microphone;
      const toggle = button(
        microphone?.muted ? "取消麦克风静音" : "麦克风静音",
        async () => {
          toggle.disabled = true;
          try {
            if (!isDemo())
              await api("microphone", "POST", { muted: !microphone.muted }, d);
            toast("已更新麦克风状态");
            closeDialog();
            openTool("audio");
          } catch (error) {
            toast(error.message, "error");
            toggle.disabled = false;
          }
        },
      );
      toggle.disabled = !microphone?.available;
      body.append(
        toggle,
        button("刷新设备列表", () => {
          closeDialog();
          openTool("audio");
        }),
        el(
          "p",
          "lp-note",
          "切换系统默认设备；麦克风静音作用于默认输入设备。应用内单独指定的设备需在对应应用中调整。",
        ),
      );
    } catch (error) {
      status.textContent = error.message;
    }
  }
  function clipboardPanel(body, d) {
    const text = el("textarea", "sf-clipboard");
    text.rows = 7;
    text.placeholder = "读取文字，或输入要传给另一台设备的内容";
    text.setAttribute("aria-label", "待传输文字");
    const row = el("div", "sf-row");
    async function act(fn) {
      try {
        await fn();
      } catch (error) {
        toast(error.message, "error");
      }
    }
    row.append(
      button("读取电脑文字", () =>
        act(async () => {
          text.value = isDemo()
            ? "电脑剪贴板示例"
            : (await api("clipboard", "GET", undefined, d)).text;
        }),
      ),
      button(
        "发送到电脑",
        () =>
          act(async () => {
            if (!isDemo())
              await api("clipboard", "POST", { text: text.value }, d);
            toast("已写入 " + d.name + " 剪贴板");
          }),
        "lp-localbutton primary",
      ),
      button("读取本机文字", () =>
        act(async () => {
          text.value = native
            ? (await nativeCall("readLocalClipboard")).text
            : await navigator.clipboard.readText();
        }),
      ),
      button("复制到本机", () =>
        act(async () => {
          if (native) await nativeCall("writeLocalClipboard", [text.value]);
          else await navigator.clipboard.writeText(text.value);
          toast("已复制到本机");
        }),
      ),
    );
    body.append(
      text,
      row,
      el("p", "lp-note", "仅在点击时读取或写入文字，每次最多 200 KB。"),
    );
  }
  function shortcutPanel(body, d) {
    const kind = select([
        ["website", "网站"],
        ["folder", "电脑文件夹"],
      ]),
      name = input(),
      target = input();
    name.maxLength = 80;
    target.placeholder = "https://github.com";
    kind.addEventListener(
      "change",
      () =>
        (target.placeholder =
          kind.value === "website"
            ? "https://github.com"
            : d.os === "mac"
              ? "/Users/你的用户名/Projects"
              : "C:\\Users\\你的用户名\\Projects"),
    );
    const submit = button(
      "添加到启动台",
      async () => {
        submit.disabled = true;
        try {
          if (!name.value.trim()) throw new Error("请输入名称");
          const result = isDemo()
            ? { id: uid(), name: name.value.trim(), kind: kind.value }
            : await api(
                "apps",
                "POST",
                {
                  name: name.value.trim(),
                  path: target.value.trim(),
                  kind: kind.value,
                },
                d,
              );
          if (!d.apps.some((a) => a.id === result.id))
            d.apps.push({
              id: result.id,
              name: result.name,
              kind: result.kind,
              icon: result.kind === "website" ? "globe" : "folder",
            });
          save();
          render();
          closeDialog();
          toast("已添加 " + result.name);
        } catch (error) {
          toast(error.message, "error");
        } finally {
          submit.disabled = false;
        }
      },
      "lp-localbutton primary",
    );
    body.append(
      field("类型", kind),
      field("名称", name),
      field("电脑上打开的地址 / 路径", target),
      submit,
      el(
        "p",
        "lp-note",
        "网站通过电脑默认浏览器打开。文件夹需要填写目标电脑上的完整路径。",
      ),
    );
  }
  function bytes(n) {
    return n >= 1048576
      ? (n / 1048576).toFixed(1) + " MB"
      : Math.ceil(n / 1024) + " KB";
  }
  function encode(bytes) {
    let result = "";
    for (let i = 0; i < bytes.length; i += 32768)
      result += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(result);
  }
  async function sha(bytes) {
    if (!crypto.subtle)
      throw new Error(
        "当前环境不支持文件校验，请使用 Android 安装版或本机浏览器",
      );
    return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
      .map((x) => x.toString(16).padStart(2, "0"))
      .join("");
  }
  function filesPanel(body, d) {
    const picker = input("", "file");
    picker.accept = "*/*";
    const status = el("p", "lp-note"),
      progress = el("progress", "sf-progress");
    progress.max = 100;
    progress.value = 0;
    progress.hidden = true;
    const list = el("div", "sf-file-list"),
      cancel = button("取消传输", () => {
        cancelled = true;
      });
    cancel.hidden = true;
    let cancelled = false,
      uploadId = null;
    function busy(value) {
      operationBusy = value;
      picker.disabled = value;
      cancel.hidden = !value;
      progress.hidden = !value;
      list.querySelectorAll("button").forEach((b) => (b.disabled = value));
    }
    async function refresh() {
      list.replaceChildren();
      try {
        const data = isDemo()
          ? { files: [] }
          : await api("files", "GET", undefined, d);
        if (dialogMode !== "files" || dialogTarget?.id !== d.id) return;
        for (const file of data.files) {
          const row = el("div", "sf-file-row"),
            copy = el("div");
          copy.append(
            el("p", "", file.name),
            el(
              "small",
              "",
              bytes(file.size) +
                " · " +
                (file.direction === "outgoing"
                  ? "电脑 → 本机"
                  : "已发送到电脑"),
            ),
          );
          row.append(copy);
          if (file.direction === "outgoing") {
            const download = button("保存到本机", () => receive(file)),
              remove = button(
                "移除",
                async () => {
                  try {
                    await api("files/" + file.id, "DELETE", undefined, d);
                    refresh();
                  } catch (error) {
                    toast(error.message, "error");
                  }
                },
                "lp-textbutton",
              );
            row.append(download, remove);
          }
          list.append(row);
        }
        if (!data.files.length)
          list.append(
            el("p", "lp-note", "暂无文件。电脑发送的文件会显示在这里。"),
          );
      } catch (error) {
        status.textContent = error.message;
      }
    }
    async function receive(file) {
      if (operationBusy) return;
      cancelled = false;
      busy(true);
      try {
        status.textContent = "正在下载 " + file.name;
        if (
          !Number.isSafeInteger(file.size) ||
          file.size < 0 ||
          file.size > 20 * 1048576 ||
          !/^[a-f0-9]{64}$/.test(file.sha256)
        )
          throw new Error("文件信息无效或超过 20 MB");
        const bytes = new Uint8Array(file.size);
        let offset = 0;
        while (offset < file.size) {
          if (cancelled) throw new Error("已取消传输");
          const chunk = await api(
              "files/" + file.id + "/chunk?offset=" + offset,
              "GET",
              undefined,
              d,
            ),
            raw = atob(chunk.data);
          if (
            !raw.length ||
            chunk.offset !== offset + raw.length ||
            chunk.offset > file.size
          )
            throw new Error("下载分片无效");
          for (let i = 0; i < raw.length; i++)
            bytes[offset + i] = raw.charCodeAt(i);
          offset = chunk.offset;
          progress.value = (offset / file.size) * 100;
        }
        if ((await sha(bytes)) !== file.sha256)
          throw new Error("文件校验失败，请重新下载");
        if (cancelled) throw new Error("已取消传输");
        status.textContent = "校验通过，请选择保存位置";
        if (native)
          await nativeCall("saveFile", [file.name, encode(bytes)], 300000);
        else {
          const url = URL.createObjectURL(new Blob([bytes])),
            link = el("a");
          link.href = url;
          link.download = file.name;
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 60000);
        }
        status.textContent = "已保存 " + file.name;
      } catch (error) {
        status.textContent = error.message;
        toast(error.message, "error");
      } finally {
        busy(false);
      }
    }
    picker.addEventListener("change", async () => {
      const file = picker.files?.[0];
      if (!file) return;
      if (file.size > 20 * 1048576) {
        toast("每个文件最多 20 MB", "warning");
        picker.value = "";
        return;
      }
      if (operationBusy) return;
      cancelled = false;
      busy(true);
      uploadId = null;
      try {
        if (isDemo()) throw new Error("演示模式不发送真实文件");
        status.textContent = "正在校验 " + file.name;
        const bytes = new Uint8Array(await file.arrayBuffer()),
          hash = await sha(bytes);
        const created = await api(
          "files",
          "POST",
          { name: file.name, size: file.size },
          d,
        );
        uploadId = created.id;
        status.textContent = "正在发送 " + file.name;
        let offset = 0;
        while (offset < file.size) {
          if (cancelled) throw new Error("已取消传输");
          const next = bytes.subarray(
            offset,
            Math.min(offset + 49152, file.size),
          );
          const response = await api(
            "files/" + uploadId + "/chunk",
            "POST",
            { offset, data: encode(next) },
            d,
          );
          if (response.offset !== offset + next.length)
            throw new Error("电脑返回的传输进度不一致");
          offset = response.offset;
          progress.value = file.size ? (offset / file.size) * 100 : 100;
        }
        if (cancelled) throw new Error("已取消传输");
        const result = await api(
          "files/" + uploadId + "/finish",
          "POST",
          { sha256: hash },
          d,
        );
        uploadId = null;
        status.textContent = result.warning || "发送完成 · 已通过 SHA-256 校验";
        await refresh();
      } catch (error) {
        if (uploadId)
          await api("files/" + uploadId, "DELETE", undefined, d).catch(
            () => {},
          );
        status.textContent = error.message;
        toast(error.message, "error");
      } finally {
        busy(false);
        picker.value = "";
      }
    });
    body.append(
      field("发送本机文件到电脑", picker),
      el(
        "p",
        "lp-note",
        "每个文件最多 20 MB，接收文件保存在电脑“下载 / 启动台传输”。从电脑发送：在电脑控制端点击“发送文件给平板”。",
      ),
      progress,
      status,
      cancel,
      list,
      button("刷新文件列表", refresh),
    );
    refresh();
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && gesture) void finishGesture(gesture, "cancel");
    if (document.hidden && runner.job?.state === "running") {
      runner.pause();
    }
  });
  window.addEventListener("pagehide", () => {
    void finishGesture(gesture, "cancel");
  });
  function back() {
    if (gesture) {
      void finishGesture(gesture, "cancel");
      return true;
    }
    if (!overlay.hidden) {
      closeDialog();
      return true;
    }
    if (featurePage) {
      showView("home");
      return true;
    }
    return false;
  }
  return {
    suspend() { runner.pause(); void finishGesture(gesture, 'cancel'); },
    render: renderHome,
    update,
    openScenes,
    hidePage,
    back,
    get busy() {
      return runner.busy || operationBusy || !overlay.hidden;
    },
  };
};
