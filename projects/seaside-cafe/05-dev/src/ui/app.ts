import characters from "../data/characters.json";
import initial from "../data/initial.json";
import presentation from "../data/presentation.json";
import schedule from "../data/schedule.json";
import compiled from "../generated/story.json";
import { Player, SAVE_REJECTED, tryRestore, type View } from "../engine/player";
import { createState, readStat } from "../engine/state";
import {
  browserStorage,
  defaultComfort,
  readComfort,
  readSave,
  readSettings,
  saveScriptMatches,
  writePreferences,
  writeSave,
  type Comfort,
  type SaveData,
  type SaveStorage,
  type Settings,
  type TextSpeed,
} from "../engine/storage";
import type { GameState, Pos, Story } from "../engine/types";
import { decodeImage, ImageCache, ImagePresenter } from "./images";

type Look = { background: string; place: string | null; shift?: { includes: string; background: string } };
type Mode = "title" | "settings" | "saves" | "log" | "play" | "version" | "menu";
type Back = "title" | "menu" | "play";

const cast = new Map(characters.map((person) => [person.name, person]));
const looks = presentation as Record<string, Look>;
const script = compiled as Story;
const scriptVersion = compiled.version;
const cues: Record<string, string> = {};
for (const [key, look] of Object.entries(looks)) {
  if (look.shift) cues[key] = look.shift.includes;
}

const autoStops = [
  { ms: 2800, label: "慢" },
  { ms: 2200, label: "稍慢" },
  { ms: 1600, label: "中" },
  { ms: 800, label: "快" },
] as const;

export function mount(root: ParentNode, storage: SaveStorage = browserStorage()): void {
  const stage = el("div", "stage");
  const bg = el("div", "bg");
  const portrait = document.createElement("img");
  portrait.alt = "";
  portrait.hidden = true;
  portrait.className = "scene-portrait portrait";
  const content = el("div", "scene-content");
  stage.append(bg, portrait, content);
  root.append(stage);
  const backgrounds = new ImageCache(decodeImage, 4);
  const portraits = new ImageCache(decodeImage, 3);
  const backgroundImage = new ImagePresenter(backgrounds, (image) => {
    bg.style.backgroundImage = image ? `url("${image.src}")` : "";
  });
  let portraitClass = "portrait";
  const portraitImage = new ImagePresenter(portraits, (image) => {
    portrait.hidden = image === null;
    if (image) {
      portrait.className = `scene-portrait ${portraitClass}`;
      portrait.src = image.src;
    }
  });
  let mode: Mode = "title";
  let backTo: Back = "title";
  let logBack: "play" | "menu" = "play";
  let saveMode: "load" | "save" = "load";
  let renderToken = 0;
  let player = Player.start(script, createState(initial.vars), schedule.totalDays, cues);
  let settings: Settings = { speed: "mid", scale: "mid" };
  let comfort: Comfort = defaultComfort();
  let auto = false;
  let skipping = false;
  let played = false;
  let error = "";
  let banner = "";
  let pending: SaveData | null = null;
  let continueReady = false;
  let confirmLeave = false;
  let overwrite: { slot: string; data: SaveData } | null = null;
  const backlog: { who: string; text: string }[] = [];
  let seenLine = "";
  let revealTimer = 0;
  let paceTimer = 0;
  let revealState = { key: "", count: 0, done: true };
  // 第 14 天、第 40 天播完后先停在章节结束页，点「继续」才进下一章的天数卡。
  const chapterEnds: Record<number, { day: number; title: string; line: string; background: string }> = {
    15: { day: 14, title: "第一章结束", line: "第一章到这里。店门还开着。", background: "bg-plaza-fireworks" },
    41: { day: 40, title: "第二章结束", line: "第二章到这里。店门还开着。", background: "bg-chaoxi-night" },
  };
  let chapterEndDone: number | null = null;
  function chapterEndOf(view: View) {
    if (view.kind !== "day" || chapterEndDone === view.day) return null;
    return chapterEnds[view.day] ?? null;
  }

  const asset = (rel: string) => `${import.meta.env.BASE_URL}${rel}`;

  function clearTimers() {
    window.clearInterval(revealTimer);
    window.clearTimeout(paceTimer);
  }

  function resetTranscript() {
    backlog.length = 0;
    seenLine = "";
    revealState = { key: "", count: 0, done: true };
  }

  function portraitOf(view: View): { src: string; cat: boolean } | null {
    if (view.kind !== "line" && view.kind !== "choice" && view.kind !== "minigame") return null;
    if (!view.portrait) return null;
    const person = cast.get(view.portrait);
    if (!person?.id) return null;
    const tag = view.expr || "normal";
    return { src: asset(`assets/portraits/${person.id}/${person.id}_${tag}.webp`), cat: person.id === "na-tie" };
  }

  function placeText(place: string | null | undefined): string {
    return typeof place === "string" ? place.trim() : "";
  }

  function placeName(view: View): string {
    if (!("scene" in view)) return "";
    return placeText(looks[`${view.sourceDay}:${view.scene}`]?.place);
  }

  function shownPlace(saved: string | undefined): string {
    const raw = saved?.trim() ?? "";
    if (!raw) return "";
    const hits = Object.entries(looks).filter(([key]) => key.endsWith(`:${raw}`));
    if (!hits.length) return raw;
    const names = hits.map(([, look]) => placeText(look.place));
    if (names.every((name) => name === names[0])) return names[0];
    return raw;
  }

  function lookId(view: View): string {
    if (view.kind === "line" || view.kind === "choice" || view.kind === "minigame" || view.kind === "input") {
      const look = looks[`${view.sourceDay}:${view.scene}`];
      const cueHit = view.kind === "line" || view.kind === "choice" ? view.cueHit : false;
      const id = look && cueHit && look.shift ? look.shift.background : look?.background;
      if (id) return id;
    }
    if (view.kind === "day") {
      const first = script.days.find((day) => day.day === view.day)?.scenes[0];
      const id = first ? looks[`${view.day}:${first.id}`]?.background : "";
      if (id) return id;
    }
    return "bg-chaoxi-dusty-afternoon";
  }

  function backgroundOf(view: View): string {
    const chapterEnd = chapterEndOf(view);
    if (chapterEnd) return asset(`assets/backgrounds/${chapterEnd.background}/${chapterEnd.background}.webp`);
    if (view.kind === "end") return asset("assets/backgrounds/bg-lighthouse-dusk/bg-lighthouse-dusk.webp");
    const id = lookId(view);
    return asset(`assets/backgrounds/${id}/${id}.webp`);
  }

  function shellBackground(): string {
    if (mode === "title" || mode === "version") return asset("assets/backgrounds/bg-old-street-day/bg-old-street-day.webp");
    if (mode === "settings" || mode === "saves") return asset("assets/backgrounds/bg-chaoxi-day/bg-chaoxi-day.webp");
    return "";
  }

  function warmBackgrounds(view: View | null) {
    const ids: string[] = [];
    if (!view) {
      ids.push("bg-chaoxi-dusty-afternoon", "bg-chaoxi-day");
    } else if ("day" in view) {
      const sourceDay = "sourceDay" in view ? view.sourceDay : view.day;
      const dayIndex = script.days.findIndex((day) => day.day === sourceDay);
      const day = script.days[dayIndex];
      if (!day) return;
      const sceneIndex = "scene" in view ? day.scenes.findIndex((scene) => scene.id === view.scene) : 0;
      const look = "scene" in view ? looks[`${sourceDay}:${view.scene}`] : null;
      if (look?.shift) ids.push(look.shift.background);
      const next = day.scenes.slice(sceneIndex + 1, sceneIndex + 3);
      for (const scene of next) {
        const look = looks[`${sourceDay}:${scene.id}`];
        if (look) ids.push(look.background);
      }
      if (!next.length) {
        const nextDay = script.days[dayIndex + 1];
        const scene = nextDay?.scenes[0];
        const look = scene ? looks[`${nextDay.day}:${scene.id}`] : null;
        if (look) ids.push(look.background);
      }
    }
    // Only warm nearby scenes, rather than decode the entire art collection.
    for (const id of [...new Set(ids)].slice(0, 2)) {
      void backgrounds.load(asset(`assets/backgrounds/${id}/${id}.webp`)).catch(() => undefined);
    }
  }

  function remember(view: View) {
    if (view.kind !== "line" || mode !== "play") return;
    const cursor = player.pos.jump ?? player.pos;
    const key = `${view.day}:${view.scene}:${cursor.blockIndex}:${cursor.lineIndex}:${view.text}`;
    if (key === seenLine) return;
    seenLine = key;
    const who = view.speaker ?? (view.lineKind === "letter" ? "信" : "旁白");
    backlog.push({ who, text: view.text });
    if (backlog.length > 300) backlog.shift();
  }

  function lineKey(view: Extract<View, { kind: "line" }>): string {
    const cursor = player.pos.jump ?? player.pos;
    return `${view.day}|${view.scene}|${cursor.blockIndex}|${cursor.lineIndex}|${view.text}`;
  }

  let persistQueue: Promise<void> = Promise.resolve();
  function persist() {
    persistQueue = persistQueue.then(() => writePreferences(storage, settings, comfort));
  }

  async function autosave() {
    if (!played) return;
    if (mode === "title" || mode === "version") return;
    try {
      player.view();
      await writeSave(storage, "auto", snapshot());
      continueReady = true;
    } catch {
      // 位置已经坏了就不要覆盖自动档。
    }
  }

  function snapshot(): SaveData {
    const view = player.view();
    const onChapterEnd = chapterEndOf(view);
    const day = onChapterEnd ? onChapterEnd.day : "day" in view ? view.day : script.days[script.days.length - 1]?.day ?? 1;
    const chapter = onChapterEnd ? onChapterEnd.title.replace("结束", "") : "chapter" in view ? view.chapter : "";
    const place = placeName(view);
    return {
      v: 1,
      scriptVersion,
      savedAt: new Date().toISOString(),
      pos: structuredClone(player.pos) as Pos,
      state: structuredClone(player.state) as GameState,
      chapterEndDone,
      summary: { day, name: player.state.playerName, gender: player.state.gender, chapter, place, background: lookId(view) },
    };
  }

  function pageClass(view: View | null): string {
    if (mode === "title" || mode === "version") return "page-title";
    if (mode === "settings") return "page-settings";
    if (mode === "saves") return "page-save";
    if (mode === "menu" || mode === "log") return "page-quick";
    if (!view) return "page-title";
    if (view.kind === "line" && view.lineKind !== "dialogue") return "page-narration";
    if (view.kind === "line") return "page-dialogue";
    if (view.kind === "choice" && view.id !== schedule.genderChoiceId && !schedule.mapChoiceIds.includes(view.id)) return "page-choices";
    if (view.kind === "minigame") return "page-mini";
    if (chapterEndOf(view)) return "page-end page-end-chapter";
    if (view.kind === "day") return "page-day";
    if (view.kind === "end") return "page-end";
    if (view.kind === "choice" && view.id === schedule.genderChoiceId) return "page-gender";
    if (view.kind === "choice" && schedule.mapChoiceIds.includes(view.id)) return "page-map";
    if (view.kind === "input") return "page-name";
    return "page-dialogue";
  }

  function render() {
    clearTimers();
    const token = ++renderToken;
    const playing = mode === "play" || mode === "menu" || mode === "log";
    let view: View | null = null;
    if (playing) {
      try {
        view = player.view();
      } catch {
        banner = SAVE_REJECTED;
        mode = "title";
        auto = false;
        skipping = false;
        view = null;
      }
    }
    stage.className = `stage ${pageClass(playing ? view : null)}`;
    content.replaceChildren();
    const painted = playing && view ? backgroundOf(view) : shellBackground();
    void backgroundImage.show(painted || null).then((ready) => {
      if (ready && token === renderToken) warmBackgrounds(view);
    });
    const targetPortrait = playing && view && mode !== "title" && showPortrait(view) ? portraitOf(view) : null;
    portraitClass = targetPortrait?.cat ? "cat" : "portrait";
    void portraitImage.show(targetPortrait?.src ?? null);
    if (playing && view && mode !== "title") {
      if (mode === "play") remember(view);
      appendPlay(view);
    }
    if (mode === "menu") content.append(menuOverlay());
    if (mode === "log") content.append(logOverlay());
    if (mode === "title") content.append(titleCard());
    if (mode === "settings") content.append(settingsPanel());
    if (mode === "saves") void paintSaves(token);
    if (mode === "version") content.append(versionModal());
    if (confirmLeave) content.append(leaveModal());
    if (mode === "play" && view) schedulePace(view);
  }

  function pageScreen(view: View): boolean {
    if (view.kind === "day" || view.kind === "end" || view.kind === "input" || view.kind === "minigame") return true;
    return view.kind === "choice" && (view.id === schedule.genderChoiceId || schedule.mapChoiceIds.includes(view.id));
  }

  function appendPlay(view: View) {
    // 设计稿里的这几页不带顶栏。
    if (!pageScreen(view) || mode !== "play") content.append(hud(view));
    const chapterEnd = chapterEndOf(view);
    if (chapterEnd && view.kind === "day") content.append(chapterEndPage(view.day, chapterEnd));
    else if (view.kind === "day") content.append(dayModal(view));
    else if (view.kind === "end") content.append(endModal(view));
    else if (view.kind === "line") content.append(lineCard(view));
    else if (view.kind === "choice" && view.id === schedule.genderChoiceId) content.append(genderModal(view));
    else if (view.kind === "choice" && schedule.mapChoiceIds.includes(view.id)) content.append(mapPanel(view));
    else if (view.kind === "choice") content.append(choiceList(view));
    else if (view.kind === "input") content.append(nameModal());
    else if (view.kind === "minigame") content.append(minigameModal(view));
  }

  function showPortrait(view: View): boolean {
    if (view.kind === "minigame") return false;
    if (view.kind === "line") return true;
    if (view.kind === "choice" && view.id !== schedule.genderChoiceId && !schedule.mapChoiceIds.includes(view.id)) return true;
    return false;
  }

  function hud(view: View): HTMLElement {
    const bar = el("header", "hud");
    const inner = el("div", "hud-inner");
    const chapterEnd = chapterEndOf(view);
    // 章节结束页的卡片写的是上一章最后一天，顶栏跟卡片一致。
    const day = chapterEnd ? chapterEnd.day : "day" in view ? view.day : 1;
    const chapter = chapterEnd ? chapterEnd.title.replace("结束", "") : "chapter" in view ? view.chapter : "";
    const place = placeName(view);
    const capsule = el("p", "hud-day");
    capsule.append(el("b", "", `第 ${day} 天`));
    capsule.append(el("span", "hud-total", `/ ${schedule.totalDays}`));
    if (chapter) capsule.append(el("span", "hud-chapter", chapter));
    if (place) capsule.append(el("span", "hud-place", place));
    const actions = el("nav", "hud-actions");
    actions.setAttribute("aria-label", "顶部菜单");
    actions.append(
      hudButton("自动", auto, () => {
        auto = !auto;
        if (auto) skipping = false;
        render();
      }),
      hudButton("快进", skipping, () => {
        skipping = !skipping;
        if (skipping) auto = false;
        render();
      }),
      hudButton("日志", false, () => {
        logBack = mode === "menu" ? "menu" : "play";
        mode = "log";
        render();
      }),
      hudButton("菜单", false, () => {
        if (mode === "menu") {
          mode = "play";
          confirmLeave = false;
        } else {
          mode = "menu";
          void autosave();
        }
        render();
      }, mode === "menu"),
    );
    inner.append(capsule, actions);
    bar.append(inner);
    return bar;
  }

  function lineCard(view: Extract<View, { kind: "line" }>): HTMLElement {
    const panel = el("section", view.lineKind === "dialogue" ? "dialogue" : "dialogue is-narration");
    panel.setAttribute("aria-label", view.lineKind === "dialogue" ? "对白" : "旁白");
    if (view.speaker) {
      const plate = el("h2", "nameplate", view.speaker);
      panel.append(plate);
    }
    if (view.fast) panel.append(el("p", "fast-tag", "快进的一天"));
    const text = el("p", view.lineKind === "narration" ? "line is-narration" : view.lineKind === "letter" ? "line is-letter" : "line");
    panel.append(text);
    panel.addEventListener("click", () => {
      if (mode !== "play") return;
      advanceLine();
    });
    startReveal(panel, text, view);
    return panel;
  }

  function startReveal(panel: HTMLElement, node: HTMLElement, view: Extract<View, { kind: "line" }>) {
    const key = lineKey(view);
    const chars = [...view.text];
    if (revealState.key !== key) revealState = { key, count: 0, done: false };
    const instant = mode === "play" && (reducedMotion() || settings.speed === "instant" || skipping);
    if (instant) revealState.count = chars.length;
    node.textContent = chars.slice(0, revealState.count).join("");
    revealState.done = revealState.count >= chars.length;
    if (revealState.done) panel.append(continueEl());
    if (mode !== "play" || revealState.done) return;
    const delay = settings.speed === "slow" ? 80 : settings.speed === "fast" ? 16 : 48;
    revealTimer = window.setInterval(() => {
      if (!node.isConnected) {
        window.clearInterval(revealTimer);
        return;
      }
      revealState.count += 1;
      node.textContent = chars.slice(0, revealState.count).join("");
      if (revealState.count >= chars.length) {
        revealState.done = true;
        window.clearInterval(revealTimer);
        panel.append(continueEl());
        schedulePace(player.view());
      }
    }, delay);
  }

  function finishTyping() {
    const view = player.view();
    if (view.kind !== "line") return;
    window.clearInterval(revealTimer);
    revealState = { key: lineKey(view), count: [...view.text].length, done: true };
    const node = stage.querySelector(".dialogue .line");
    if (node) node.textContent = view.text;
    if (!stage.querySelector(".dialogue .continue")) stage.querySelector(".dialogue")?.append(continueEl());
    schedulePace(view);
  }

  function advanceLine() {
    if (skipping) {
      skipping = false;
      const view = player.view();
      if (view.kind === "line") revealState = { key: lineKey(view), count: [...view.text].length, done: true };
      render();
      return;
    }
    if (!revealState.done) {
      finishTyping();
      return;
    }
    act(() => player.advance());
  }

  function schedulePace(view: View) {
    window.clearTimeout(paceTimer);
    if (mode !== "play") return;
    if (view.kind !== "line" && view.kind !== "day") return;
    if (view.kind === "line" && !revealState.done) return;
    if (chapterEndOf(view)) return;
    if (!auto && !skipping) return;
    const wait = skipping ? 80 : comfort.autoMs;
    paceTimer = window.setTimeout(() => {
      if (mode !== "play" || (!auto && !skipping)) return;
      const current = player.view();
      if (current.kind !== "line" && current.kind !== "day") return;
      if (current.kind === "line" && !revealState.done) return;
      act(() => player.advance());
    }, wait);
  }

  function choiceList(view: Extract<View, { kind: "choice" }>): HTMLElement {
    const list = el("div", "choice-list");
    list.setAttribute("aria-label", "选项");
    view.options.forEach((option, index) => {
      const node = button(option.label, "choice", () => pick(index));
      const label = el("span", "", option.label);
      node.textContent = "";
      node.append(label);
      list.append(node);
    });
    return list;
  }

  function shade(kind: "day" | "end" | "soft"): HTMLElement {
    return el("div", `shade shade-${kind}`);
  }

  function dayModal(view: Extract<View, { kind: "day" }>): HTMLElement {
    const box = el("section", "paper center-card day-card");
    box.setAttribute("aria-label", `第 ${view.day} 天`);
    box.append(el("p", "chapter", view.chapter));
    const rule = el("div", "day-rule");
    rule.setAttribute("aria-hidden", "true");
    rule.append(el("i"));
    const num = el("p", "day-num");
    num.append(el("small", "", "第"), document.createTextNode(String(view.day)), el("small", "", "天"));
    const total = schedule.totalDays;
    const pct = `${(((view.day - 1) / Math.max(1, total - 1)) * 100).toFixed(2)}%`;
    const track = el("div", "summer-track");
    track.setAttribute("aria-hidden", "true");
    const done = el("span", "done");
    done.style.width = pct;
    const now = el("span", "now");
    now.style.left = pct;
    track.append(done, now);
    const labels = el("div", "summer-labels");
    labels.setAttribute("aria-hidden", "true");
    labels.append(el("span", "", "第 1 天"), el("span", "", `第 ${total} 天`));
    box.append(rule, num, el("p", "day-total", `${total} 天里的第 ${view.day} 天`), track, labels);
    box.append(button("进入这一天", "btn btn-primary", () => act(() => player.advance())));
    const frag = document.createDocumentFragment();
    frag.append(shade("day"), box);
    return frag as unknown as HTMLElement;
  }

  function chapterEndPage(nextDay: number, info: { day: number; title: string; line: string }): HTMLElement {
    const box = el("section", "paper center-card end-page");
    box.setAttribute("aria-label", info.title);
    box.append(el("p", "chapter", `第 ${info.day} 天`), el("h2", "end-title", info.title), el("p", "end-line", info.line));
    const actions = el("div", "end-actions");
    actions.append(button("继续", "btn btn-primary", () => {
      chapterEndDone = nextDay;
      auto = false;
      void autosave();
      render();
    }));
    box.append(actions);
    const frag = document.createDocumentFragment();
    frag.append(shade("end"), box);
    return frag as unknown as HTMLElement;
  }

  function endingBadge(): string {
    const vars = player.state.vars;
    const locked = (vars["锁定"] ?? "").trim();
    const stay = vars["去向"] !== "离开";
    if (!locked || locked === "无") return stay ? "独自留下" : "回到城市";
    if (vars["关键"] === "对" && readStat(player.state, locked, "romance") >= 35) return `${locked} · 好结局`;
    return `${locked} · 普通结局 · ${stay ? "留下" : "回城"}`;
  }

  function streetLine(): string {
    const rep = player.state.reputation;
    if (rep >= 70) return "老街保住了。";
    if (rep >= 40) return "码头尽头的旧冷库和空仓库改建了。";
    return "老街其余铺面被收购了，潮汐还在。";
  }

  function endModal(view: Extract<View, { kind: "end" }>): HTMLElement {
    const box = el("section", "paper center-card end-page");
    box.setAttribute("aria-label", "夏天结束");
    box.append(
      el("p", "chapter", `第 ${view.day} 天 · 末夏`),
      el("h2", "end-title", "夏天结束"),
      el("p", "end-kind", endingBadge()),
      el("p", "end-line", "夏天过去了，店门还开着。"),
      el("p", "end-street", streetLine()),
    );
    const actions = el("div", "end-actions");
    actions.append(button("回到标题", "btn btn-primary", () => {
      auto = false;
      skipping = false;
      mode = "title";
      render();
    }));
    box.append(actions);
    const frag = document.createDocumentFragment();
    frag.append(shade("end"), box);
    return frag as unknown as HTMLElement;
  }

  function genderModal(view: Extract<View, { kind: "choice" }>): HTMLElement {
    const box = el("section", "paper center-card gender-card");
    box.setAttribute("aria-label", "你是");
    box.append(el("h2", "", "你是"), el("p", "lead", "这一选择决定谁能谈恋爱。主线不变。"));
    const grid = el("div", "gender-grid");
    view.options.forEach((option, index) => {
      const node = button("", "gender-option", () => pick(index));
      node.append(el("span", "gender-mark", option.label.includes("女") ? "女" : "男"), el("b", "", option.label));
      node.querySelector(".gender-mark")?.setAttribute("aria-hidden", "true");
      grid.append(node);
    });
    box.append(grid);
    const frag = document.createDocumentFragment();
    frag.append(shade("soft"), box);
    return frag as unknown as HTMLElement;
  }

  function nameModal(): HTMLElement {
    const box = el("section", "paper center-card name-card");
    box.setAttribute("aria-label", "你的名字");
    box.append(el("h2", "", "你的名字"), el("p", "lead", "最多八个字。这一章还没有人这样叫你。"));
    const form = document.createElement("form");
    const field = el("div", "name-field");
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = 8;
    input.setAttribute("aria-label", "你的名字");
    input.value = player.state.playerName;
    const count = el("span", "count");
    field.append(input, count);
    // 用普通按钮，点一下只走 click；回车仍会触发表单提交。避免提交后表单已被换掉的警告。
    const submit = button("就用这个名字", "btn btn-primary", () => form.requestSubmit());
    const errorLine = el("p", "form-error");
    errorLine.id = "name-error";
    // 去掉空白后是空的，就提示「名字不能是空的」，按钮不能点。
    const sync = () => {
      const length = [...input.value.trim()].length;
      count.textContent = `${[...input.value].length} / 8`;
      const empty = length === 0;
      submit.disabled = empty;
      submit.classList.toggle("is-disabled", empty);
      const message = empty ? "名字不能是空的" : error;
      errorLine.textContent = message;
      field.classList.toggle("is-error", Boolean(message));
      if (message) {
        input.setAttribute("aria-invalid", "true");
        input.setAttribute("aria-describedby", "name-error");
        if (empty) input.placeholder = "写一个名字";
        if (!errorLine.isConnected) submit.before(errorLine);
      } else {
        input.removeAttribute("aria-invalid");
        input.removeAttribute("aria-describedby");
        input.placeholder = "";
        errorLine.remove();
      }
    };
    input.addEventListener("input", () => {
      error = "";
      sync();
    });
    form.append(field);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      try {
        player.submitName(input.value);
        error = "";
        act(() => undefined);
      } catch (caught) {
        error = caught instanceof Error ? caught.message : "名字不行";
        render();
      }
    });
    form.append(submit);
    sync();
    box.append(form);
    window.setTimeout(() => input.focus(), 0);
    const frag = document.createDocumentFragment();
    frag.append(shade("soft"), box);
    return frag as unknown as HTMLElement;
  }

  function placeOf(label: string): string {
    for (const place of ["礁石滩", "码头", "灯塔", "卫生所", "邮局"]) if (label.includes(place)) return place;
    return label.replace(/^走到/, "");
  }

  function mapPanel(view: Extract<View, { kind: "choice" }>): HTMLElement {
    const panel = el("section", "panel map-panel-new");
    panel.setAttribute("aria-label", "傍晚");
    const head = el("header", "panel-head");
    head.append(el("h2", "", "傍晚"));
    panel.append(head, el("p", "map-note", "只去一处。"));
    const spots: Record<string, [string, string]> = {
      礁石滩: ["22%", "70%"],
      码头: ["50%", "36%"],
      灯塔: ["80%", "26%"],
      卫生所: ["72%", "74%"],
      邮局: ["30%", "28%"],
    };
    const thumbs: Record<string, string> = {
      礁石滩: "bg-reef-dusk",
      码头: "bg-dock-entrance-dusk",
      灯塔: "bg-lighthouse-dusk",
      卫生所: "bg-clinic-steps-night",
      邮局: "bg-post-closed-dusk",
    };
    const canvas = el("div", "map-canvas");
    // 背景图用 BASE_URL 拼路径，游戏放在子目录下也能找到。
    canvas.style.backgroundImage = `url("${asset("assets/backgrounds/bg-reef-dusk/bg-reef-dusk.webp")}")`;
    const list = el("div", "map-list");
    const visited = player.state.vars;
    view.options.forEach((option, index) => {
      const place = placeOf(option.label);
      const [left, top] = spots[place] ?? ["40%", "46%"];
      const thumbId = thumbs[place];
      const thumbUrl = thumbId ? `url("${asset(`assets/backgrounds/${thumbId}/${thumbId}.webp`)}")` : "";
      const been = visited[`去过:${place}`] === "是";
      const pill = button("", `place${been ? " is-visited" : ""}`, () => pick(index));
      pill.style.left = left;
      pill.style.top = top;
      pill.setAttribute("aria-label", been ? `${place}，去过` : place);
      const thumb = el("span", "thumb");
      thumb.style.backgroundImage = thumbUrl;
      pill.append(thumb, document.createTextNode(place));
      canvas.append(pill);
      const pin = el("span", "pin");
      pin.style.left = left;
      pin.style.top = top;
      pin.setAttribute("aria-hidden", "true");
      pin.append(el("b", "", place));
      canvas.append(pin);
      const row = button("", `place${been ? " is-visited" : ""}`, () => pick(index));
      row.setAttribute("aria-label", been ? `${place}，去过` : place);
      const rowThumb = el("span", "thumb");
      rowThumb.style.backgroundImage = thumbUrl;
      row.append(rowThumb, el("b", "", place));
      list.append(row);
    });
    panel.append(canvas, list);
    const frag = document.createDocumentFragment();
    frag.append(shade("soft"), panel);
    return frag as unknown as HTMLElement;
  }

  function minigameModal(view: Extract<View, { kind: "minigame" }>): HTMLElement {
    const box = el("section", "paper center-card mini-card");
    box.setAttribute("aria-label", view.id);
    const art = el("div", "mini-art");
    art.setAttribute("aria-hidden", "true");
    art.style.backgroundImage = `url("${backgroundOf(view)}")`;
    const img = document.createElement("img");
    img.src = backgroundOf(view);
    img.alt = "";
    art.append(img, el("span", "mini-tag", `第 ${view.day} 天 · 小游戏占位`));
    const body = el("div", "mini-body");
    body.append(el("h2", "", view.id));
    for (const line of view.instructions) body.append(el("p", "", line));
    body.append(el("p", "mini-soon", "这一段先按普通的一杯算。"));
    if (view.notice) body.append(el("p", "form-error", view.notice));
    const actions = el("div", "mini-actions");
    for (const item of minigameActions(view)) actions.append(button(item.label, item.primary ? "btn btn-primary" : "btn", item.run));
    body.append(actions);
    box.append(art, body);
    const frag = document.createDocumentFragment();
    frag.append(shade("soft"), box);
    return frag as unknown as HTMLElement;
  }

  function minigameActions(view: Extract<View, { kind: "minigame" }>): { label: string; run: () => void; primary: boolean }[] {
    // 主按钮是剧本里的正式选项，其余选项照剧本排在中间，最后是「按普通表现继续」。
    const items: { label: string; run: () => void; primary: boolean }[] = [];
    const normalIsSkip = view.options[view.normalIndex]?.label.startsWith("先") ?? false;
    view.options.forEach((option, index) => {
      if (normalIsSkip && index === view.normalIndex) return;
      items.push({ label: option.label, run: () => pick(index), primary: items.length === 0 });
    });
    // 第 45 天「先把页合上」已经是剧本里的普通选项，「按普通表现继续」会重复，不显示。
    if (view.day !== 45) {
      items.push({ label: "按普通表现继续", run: () => { auto = false; skipping = false; act(() => player.skipMinigame()); }, primary: false });
    }
    return items;
  }

  function titleCard(): HTMLElement {
    const screen = el("div", "title-screen");
    const brand = el("div", "title-brand", "SEASIDE CAFE");
    brand.setAttribute("aria-hidden", "true");
    const card = el("section", "title-card");
    const title = el("h1");
    title.setAttribute("aria-label", "汐湾咖啡馆");
    title.append(el("span", "", "汐湾"), el("span", "", "咖啡馆"));
    card.append(el("p", "kicker", "老街十七号 · 海边的日常"), title, el("p", "subtitle", "一个夏天，一间等你回来的店。"));
    if (banner) card.append(el("p", "banner", banner));
    const list = el("div", "menu-list");
    list.append(
      button("开始游戏", "btn btn-primary", () => {
        player = Player.start(script, createState(initial.vars), schedule.totalDays, cues);
        chapterEndDone = null;
        resetTranscript();
        error = "";
        banner = "";
        pending = null;
        auto = false;
        skipping = false;
        played = true;
        confirmLeave = false;
        overwrite = null;
        mode = "play";
        void autosave();
        render();
      }),
      button("继续", "btn", () => void resume("auto"), !continueReady),
      button("读取存档", "btn", () => {
        saveMode = "load";
        backTo = "title";
        overwrite = null;
        mode = "saves";
        render();
      }),
      button("设置", "btn", () => {
        backTo = "title";
        mode = "settings";
        render();
      }),
    );
    const gallery = document.createElement("button");
    gallery.type = "button";
    gallery.className = "btn is-disabled";
    gallery.disabled = true;
    gallery.setAttribute("aria-disabled", "true");
    gallery.append(document.createTextNode("图鉴"), el("span", "lock", "锁定"));
    list.append(gallery);
    list.querySelectorAll("button").forEach((item) => {
      item.setAttribute("aria-label", item.textContent ?? "");
    });
    card.append(list, el("p", "fine", "外婆的店，叫「潮汐」"));
    const stamp = el("div", "title-stamp");
    stamp.setAttribute("aria-hidden", "true");
    stamp.append(el("b", "", "潮汐"), el("span", "", "一封夏日来信"));
    screen.append(brand, card, stamp, el("p", "title-foot", "A SUMMER BY THE SEA · 汐湾咖啡馆"));
    return screen;
  }

  function settingsPanel(): HTMLElement {
    const panel = el("section", "panel settings-panel");
    panel.setAttribute("aria-label", "设置");
    panel.append(panelHead("设置", () => {
      mode = backTo;
      render();
    }));
    const form = document.createElement("form");
    form.className = "settings-form";
    form.addEventListener("submit", (event) => event.preventDefault());
    const text = textStop(settings.speed);
    form.append(sliderRow("文字速度", 0, 2, text.index, text.label, (value) => {
      settings.speed = value === 0 ? "slow" : value === 2 ? "fast" : "mid";
      void persist();
      return value === 0 ? "慢" : value === 2 ? "快" : "中";
    }));
    const pace = autoStops.findIndex((item) => item.ms === comfort.autoMs);
    const paceIndex = pace < 0 ? 2 : pace;
    form.append(sliderRow("自动速度", 0, 3, paceIndex, autoStops[paceIndex].label, (value) => {
      const stop = autoStops[value] ?? autoStops[2];
      comfort.autoMs = stop.ms;
      void persist();
      return stop.label;
    }));
    // 游戏还没有音频，音乐和音效滑条先藏起来，以后有音频再加回来。
    const screenRow = el("div", "set-row");
    screenRow.append(el("span", "", "全屏"));
    const holder = el("span");
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = comfort.fullscreen ? "switch is-on" : "switch";
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-checked", comfort.fullscreen ? "true" : "false");
    toggle.append(el("span", "switch-knob"), el("span", "", comfort.fullscreen ? "开" : "关"));
    toggle.addEventListener("click", () => void toggleFullscreen());
    holder.append(toggle);
    screenRow.append(holder);
    const langRow = el("label", "set-row");
    langRow.append(el("span", "", "语言"));
    const select = document.createElement("select");
    select.className = "lang";
    select.setAttribute("aria-label", "语言");
    const option = document.createElement("option");
    option.textContent = "简体中文";
    select.append(option);
    langRow.append(select);
    form.append(screenRow, langRow);
    panel.append(form, el("p", "fine", "按你的节奏，慢慢读。设置会自动保存。"));
    return panel;
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        comfort.fullscreen = false;
      } else {
        await document.documentElement.requestFullscreen();
        comfort.fullscreen = true;
      }
    } catch {
      comfort.fullscreen = false;
    }
    await persist();
    if (mode === "settings") render();
  }

  async function paintSaves(token: number) {
    const ids = ["auto", ...Array.from({ length: schedule.saveSlots }, (_, index) => String(index + 1))];
    const rows: { slot: string; data: SaveData | null }[] = [];
    for (const slot of ids) {
      const data = await readSave(storage, slot).catch(() => null);
      rows.push({ slot, data });
    }
    if (token !== renderToken || mode !== "saves") return;
    content.append(savePanel(rows));
    if (overwrite) content.append(overwriteModal(overwrite.data));
  }

  function savePanel(rows: { slot: string; data: SaveData | null }[]): HTMLElement {
    const panel = el("section", "panel save-panel");
    panel.setAttribute("aria-label", saveMode === "save" ? "存档" : "读档");
    const head = panelHead(saveMode === "save" ? "存档" : "读档", () => {
      overwrite = null;
      mode = backTo;
      render();
    });
    const seg = el("div", "seg");
    seg.setAttribute("role", "tablist");
    seg.setAttribute("aria-label", "存档或读档");
    seg.append(segButton("存档", saveMode === "save"), segButton("读档", saveMode === "load"));
    head.append(seg);
    panel.append(head, el("p", "fine save-note", "自动存档自己写，点它不能覆盖。"));
    const autoRow = rows[0];
    if (autoRow) panel.append(slotButton(autoRow.slot, autoRow.data, true));
    const grid = el("div", "slot-grid");
    for (const row of rows.slice(1)) grid.append(slotButton(row.slot, row.data, false));
    panel.append(grid);
    return panel;
  }

  function segButton(label: string, on: boolean): HTMLButtonElement {
    const node = button(label, on ? "is-on" : "", () => {
      saveMode = label === "存档" ? "save" : "load";
      overwrite = null;
      render();
    });
    node.setAttribute("role", "tab");
    node.setAttribute("aria-selected", on ? "true" : "false");
    return node;
  }

  function slotButton(slot: string, data: SaveData | null, automatic: boolean): HTMLButtonElement {
    const empty = !data;
    const locked = saveMode === "save" && automatic;
    const disabled = locked || (saveMode === "load" && empty);
    const node = document.createElement("button");
    node.type = "button";
    node.className = `slot${automatic ? " slot-auto" : ""}${empty ? " is-empty" : ""}${overwrite?.slot === slot ? " is-target" : ""}`;
    node.disabled = disabled;
    const thumb = el("span", empty ? "thumb thumb-empty" : "thumb");
    if (data?.summary.background) {
      const id = data.summary.background;
      thumb.style.backgroundImage = `url("${asset(`assets/backgrounds/${id}/${id}.webp`)}")`;
    }
    const copy = el("span", "slot-copy");
    const title = el("b");
    if (!data) title.textContent = automatic ? "自动" : `栏位 ${slot}`;
    else if (automatic) {
      title.append(document.createTextNode(`第 ${data.summary.day} 天`), el("em", "badge", "自动"));
    } else title.textContent = `栏位 ${slot} · 第 ${data.summary.day} 天`;
    const where = el("span", "where");
    const mismatch = data ? !saveScriptMatches(data.scriptVersion, scriptVersion) : false;
    if (!data) where.textContent = "空栏位";
    else {
      const bits = [data.summary.chapter, shownPlace(data.summary.place)].filter(Boolean);
      if (mismatch) bits.push("另一版");
      where.textContent = bits.join(" · ") || "已保存";
    }
    const fine = el("span", "fine");
    if (!data) fine.textContent = saveMode === "save" ? "点这里记下现在" : "还没有记录";
    else fine.textContent = formatWhen(data.savedAt);
    copy.append(title, where, fine);
    node.append(thumb, copy);
    node.addEventListener("click", (event) => {
      event.stopPropagation();
      if (disabled) return;
      void onSlot(slot, data);
    });
    return node;
  }

  async function onSlot(slot: string, data: SaveData | null) {
    if (saveMode === "save") {
      if (slot === "auto") return;
      if (data) {
        overwrite = { slot, data };
        render();
        return;
      }
      await writeSave(storage, slot, snapshot());
      render();
      return;
    }
    if (!data) return;
    openLoaded(data);
  }

  function overwriteModal(data: SaveData): HTMLElement {
    const box = modal("覆盖这个存档？");
    const bits = [`第 ${data.summary.day} 天`, data.summary.chapter, shownPlace(data.summary.place)].filter(Boolean);
    box.append(el("h3", "", "覆盖这个存档？"), el("p", "", bits.join(" · ")));
    box.append(el("p", "fine", `${formatWhen(data.savedAt)} 写下的。盖掉就找不回来了。`));
    const actions = el("div", "modal-actions");
    actions.append(
      button("留下", "btn", () => {
        overwrite = null;
        render();
      }),
      button("覆盖", "btn btn-primary", () => {
        const slot = overwrite?.slot;
        overwrite = null;
        if (!slot) {
          render();
          return;
        }
        void writeSave(storage, slot, snapshot()).then(() => render());
      }),
    );
    box.append(actions);
    const layer = overlay(box, () => {
      overwrite = null;
      render();
    });
    return layer;
  }

  function menuOverlay(): HTMLElement {
    const sheet = el("section", "quick-card");
    sheet.setAttribute("aria-label", "快捷菜单");
    sheet.append(el("h2", "", "菜单"));
    const list = el("div", "quick-list");
    list.append(
      button("继续游戏", "btn btn-primary", () => {
        confirmLeave = false;
        mode = "play";
        render();
      }),
      button("存档", "btn", () => openSaves("save")),
      button("读档", "btn", () => openSaves("load")),
      toggleRow("自动", auto, () => {
        auto = !auto;
        if (auto) skipping = false;
        render();
      }),
      toggleRow("快进", skipping, () => {
        skipping = !skipping;
        if (skipping) auto = false;
        render();
      }),
      button("日志", "btn", () => {
        logBack = "menu";
        mode = "log";
        render();
      }),
      button("设置", "btn", () => {
        backTo = "menu";
        mode = "settings";
        render();
      }),
    );
    const leave = el("div", "quick-list leave");
    leave.append(button("回到标题", "btn btn-ghost", () => {
      confirmLeave = true;
      render();
    }));
    sheet.append(list, leave);
    return overlay(sheet, () => {
      if (confirmLeave) return;
      mode = "play";
      render();
    });
  }

  function logOverlay(): HTMLElement {
    const sheet = el("section", "quick-card log-card");
    sheet.setAttribute("aria-label", "日志");
    sheet.append(el("h2", "", "日志"));
    const list = el("div", "log-list");
    if (!backlog.length) list.append(el("p", "", "还没有对白。"));
    for (const line of backlog) {
      const row = el("article");
      row.append(el("b", "", line.who), el("p", "", line.text));
      list.append(row);
    }
    // 打开日志时停在最新一条。
    requestAnimationFrame(() => {
      list.scrollTop = list.scrollHeight;
    });
    sheet.append(list, button("关闭", "btn", () => {
      mode = logBack;
      render();
    }));
    return overlay(sheet, () => {
      mode = logBack;
      render();
    });
  }

  function leaveModal(): HTMLElement {
    const box = modal("回到标题？");
    box.append(el("h3", "", "回到标题？"), el("p", "", "这一段会停在自动存档。"));
    const actions = el("div", "modal-actions");
    actions.append(
      button("留下", "btn", () => {
        confirmLeave = false;
        render();
      }),
      button("回去", "btn btn-primary", () => void leaveToTitle()),
    );
    box.append(actions);
    return overlay(box, () => {
      confirmLeave = false;
      render();
    }, true);
  }

  async function leaveToTitle() {
    confirmLeave = false;
    auto = false;
    skipping = false;
    if (played) {
      try {
        await writeSave(storage, "auto", snapshot());
        continueReady = true;
      } catch {
        // 留下原来的自动档。
      }
    }
    mode = "title";
    render();
  }

  function versionModal(): HTMLElement {
    const box = modal("剧本版本不一样");
    box.append(
      el("h3", "", "剧本版本不一样"),
      el("p", "", "这份存档写下时的剧本和现在不是同一版。可以试着接着读；进度对不上的话，会回到标题。也可以先不读。"),
    );
    const actions = el("div", "modal-actions");
    actions.append(
      button("仍要读取", "btn btn-primary", () => {
        const data = pending;
        pending = null;
        if (!data) {
          mode = "title";
          render();
          return;
        }
        adoptSave(data);
      }),
      button("回到标题", "btn", () => {
        pending = null;
        mode = "title";
        render();
      }),
    );
    box.append(actions);
    return overlay(box, () => {
      pending = null;
      mode = "title";
      render();
    });
  }

  function openSaves(next: "load" | "save") {
    saveMode = next;
    backTo = "menu";
    overwrite = null;
    mode = "saves";
    render();
  }

  async function resume(slot: string) {
    const data = await readSave(storage, slot).catch(() => null);
    if (!data) return;
    openLoaded(data);
  }

  function openLoaded(data: SaveData) {
    if (!saveScriptMatches(data.scriptVersion, scriptVersion)) {
      pending = data;
      mode = "version";
      render();
      return;
    }
    adoptSave(data);
  }

  function adoptSave(data: SaveData) {
    const result = tryRestore(script, data.state, data.pos, schedule.totalDays, cues);
    pending = null;
    if (!result.ok) {
      banner = result.notice;
      resetTranscript();
      auto = false;
      skipping = false;
      mode = "title";
      render();
      return;
    }
    player = result.player;
    chapterEndDone = typeof data.chapterEndDone === "number" ? data.chapterEndDone : null;
    // 旧存档没有 chapterEndDone。当时的游戏在第 15、41 天的天数卡前不会停章节结束页，
    // 所以停在这两张天数卡上的旧存档直接显示天数卡，不再补出章节结束页。
    if (!("chapterEndDone" in data)) {
      const loaded = player.view();
      if (loaded.kind === "day" && loaded.day in chapterEnds) chapterEndDone = loaded.day;
    }
    banner = "";
    error = "";
    resetTranscript();
    played = true;
    confirmLeave = false;
    overwrite = null;
    mode = "play";
    render();
  }

  function pick(index: number) {
    auto = false;
    skipping = false;
    act(() => player.choose(index));
  }

  function act(run: () => void) {
    played = true;
    run();
    void autosave();
    render();
  }

  window.addEventListener("keydown", (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (confirmLeave) {
        confirmLeave = false;
        render();
        return;
      }
      if (overwrite) {
        overwrite = null;
        render();
        return;
      }
      if (mode === "menu") {
        mode = "play";
        render();
        return;
      }
      if (mode === "log") {
        mode = logBack;
        render();
        return;
      }
      if (mode === "settings" || mode === "saves") {
        mode = backTo;
        render();
        return;
      }
      if (mode === "version") {
        pending = null;
        mode = "title";
        render();
        return;
      }
      if (mode === "play") {
        mode = "menu";
        void autosave();
        render();
      }
      return;
    }
    if (mode !== "play") return;
    let view: View;
    try {
      view = player.view();
    } catch {
      banner = SAVE_REJECTED;
      auto = false;
      skipping = false;
      mode = "title";
      render();
      return;
    }
    if ((event.key === " " || event.key === "Enter") && view.kind === "line") {
      event.preventDefault();
      advanceLine();
    }
    if (/^[1-9]$/.test(event.key) && (view.kind === "choice" || view.kind === "minigame")) {
      const index = Number(event.key) - 1;
      if (view.kind === "minigame") {
        const actions = minigameActions(view);
        actions[index]?.run();
        return;
      }
      if (view.options[index]) pick(index);
    }
  });

  document.addEventListener("fullscreenchange", () => {
    const on = document.fullscreenElement !== null;
    if (comfort.fullscreen === on) return;
    comfort.fullscreen = on;
    void persist();
    if (mode === "settings") render();
  });

  void Promise.all([readSettings(storage), readComfort(storage), readSave(storage, "auto").catch(() => null)]).then(([loaded, mix, saved]) => {
    settings = loaded;
    comfort = mix;
    continueReady = Boolean(saved);
    render();
  });
}

function textStop(speed: TextSpeed): { index: number; label: string } {
  if (speed === "slow") return { index: 0, label: "慢" };
  if (speed === "fast" || speed === "instant") return { index: 2, label: "快" };
  return { index: 1, label: "中" };
}

function sliderRow(name: string, min: number, max: number, value: number, caption: string, onInput: (value: number) => string): HTMLElement {
  const row = el("label", "set-row");
  row.append(el("span", "", name));
  const line = el("span", "slider-line");
  const input = document.createElement("input");
  input.type = "range";
  input.min = String(min);
  input.max = String(max);
  input.step = "1";
  input.value = String(value);
  const percent = max === min ? 100 : ((value - min) / (max - min)) * 100;
  input.style.setProperty("--val", `${percent}%`);
  input.setAttribute("aria-valuetext", caption);
  const read = el("b", "", caption);
  const left = el("i", "", name === "音乐" || name === "音效" ? "关" : "慢");
  const right = el("i", "", name === "音乐" || name === "音效" ? "满" : "快");
  input.addEventListener("input", () => {
    const next = Number(input.value);
    const span = max === min ? 100 : ((next - min) / (max - min)) * 100;
    input.style.setProperty("--val", `${span}%`);
    const label = onInput(next);
    read.textContent = label;
    input.setAttribute("aria-valuetext", label);
  });
  line.append(left, input, right, read);
  row.append(line);
  return row;
}

function panelHead(title: string, onBack: () => void): HTMLElement {
  const head = el("header", "panel-head");
  head.append(button("返回", "btn btn-ghost", onBack), el("h2", "", title));
  return head;
}

function hudButton(label: string, on: boolean, onClick: () => void, pressed = false): HTMLButtonElement {
  const node = button(label, on ? "hud-btn is-on" : pressed ? "hud-btn is-pressed" : "hud-btn", onClick);
  if (on) node.setAttribute("aria-pressed", "true");
  return node;
}

function toggleRow(label: string, on: boolean, onClick: () => void): HTMLButtonElement {
  const node = button("", on ? "btn is-on" : "btn", onClick);
  node.append(document.createTextNode(label), el("em", "", on ? "开" : "关"));
  node.setAttribute("aria-pressed", on ? "true" : "false");
  return node;
}

function continueEl(): HTMLElement {
  const node = el("p", "continue");
  const mark = document.createElement("i");
  mark.setAttribute("aria-hidden", "true");
  node.append(el("span", "", "点击继续"), mark);
  return node;
}

function overlay(content: HTMLElement, onBackdrop?: () => void, front = false): HTMLElement {
  const layer = el("div", front ? "overlay confirm-layer" : "overlay");
  const backdrop = document.createElement("button");
  backdrop.type = "button";
  backdrop.className = "backdrop";
  backdrop.setAttribute("aria-label", "关闭");
  if (onBackdrop) {
    backdrop.addEventListener("click", (event) => {
      event.stopPropagation();
      onBackdrop();
    });
  }
  layer.append(backdrop, content);
  return layer;
}

function modal(label: string): HTMLElement {
  const box = el("div", "modal");
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", label);
  return box;
}

function mapSpot(label: string): { left: string; top: string } {
  if (label.includes("灯塔")) return { left: "38%", top: "12%" };
  if (label.includes("码头")) return { left: "8%", top: "42%" };
  if (label.includes("礁石")) return { left: "62%", top: "38%" };
  if (label.includes("卫生所")) return { left: "18%", top: "68%" };
  if (label.includes("邮局")) return { left: "58%", top: "70%" };
  return { left: "40%", top: "46%" };
}

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function button(label: string, className: string, onClick: () => void, disabled = false): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.className = disabled ? `${className} is-disabled`.trim() : className;
  node.disabled = disabled;
  if (label) node.textContent = label;
  node.addEventListener("click", (event) => {
    event.stopPropagation();
    if (node.disabled) return;
    onClick();
  });
  return node;
}

function el(tag: string, className = "", text = ""): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
