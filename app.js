"use strict";

const $ = (selector, scope = document) => scope.querySelector(selector);
const query = $("#query");
const feature = $("#feature");
const online = document.body.dataset.mode === "online";
const home = "https://geifou9-dotcom.github.io/youxia-play/";
const theater = $("#theater");
const screenArea = $("#screen");
let catalog = [];
let featured = [];
let page = 0;
let status = null;
let refreshing = false;
let toastTimer;
const pending = new Set();

function announce(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 6500);
}

function fullName(game) {
  return game.edition ? game.title + "（" + game.edition + "）" : game.title;
}

function metadata(container, values) {
  container.replaceChildren(...values.filter(Boolean).map(value => {
    const span = document.createElement("span");
    span.textContent = value;
    return span;
  }));
}

function updateButton(button) {
  const id = button.dataset.game;
  const game = catalog.find(item => item.id === id);
  if (!game) return;
  if (online) {
    const label = game.desktopOnly ? "下载合集" : button.classList.contains("hero-launch") ? "在线玩" : "开玩";
    $(".caption", button).textContent = label;
    button.setAttribute("aria-label", label + " · " + fullName(game));
    return;
  }
  const entry = status?.games[id];
  const state = entry?.state;
  const busy = pending.has(id) || state === "importing" || state === "running";
  const label = state === "running" ? "运行中" : busy ? "启动中" :
    state === "error" ? "重试" : button.classList.contains("hero-launch") ? "启动游戏" : "启动";
  button.disabled = busy;
  $(".caption", button).textContent = label;
  button.setAttribute("aria-label", label + " · " + fullName(game));
  button.title = entry?.message || fullName(game);
}

function updateControls() {
  document.querySelectorAll(".launch").forEach(updateButton);
  const online = Boolean(status?.engine);
  const text = online ? "Godot " + status.engine.split(".").slice(0, 3).join(".") + " 就绪" :
    status ? "未找到 Godot 引擎" : "本地启动器未连接";
  $("#engine").classList.toggle("online", online);
  if ($("#engine span").textContent !== text) $("#engine span").textContent = text;
}

async function refreshStatus() {
  if (refreshing) return;
  refreshing = true;
  try {
    const response = await fetch("api/status", {cache: "no-store"});
    if (!response.ok) throw new Error();
    const latest = await response.json();
    if (!latest.games || !latest.token) throw new Error();
    for (const [id, entry] of Object.entries(latest.games)) {
      const before = status?.games[id]?.state;
      if (before && before !== entry.state && ["running", "error"].includes(entry.state)) {
        const game = catalog.find(item => item.id === id);
        announce((game ? fullName(game) + " · " : "") + entry.message);
      }
    }
    status = latest;
  } catch {
    status = null;
  } finally {
    refreshing = false;
    updateControls();
  }
}

async function launch(id) {
  if (online && catalog.find(g=>g.id===id)?.desktopOnly) return $(".download").click(); if (online) return openGame(catalog.find(item => item.id === id));
  if (pending.has(id)) return;
  if (!status) {
    await refreshStatus();
    if (!status) {
      announce("请从平台文件夹运行 Start.cmd，使用它打开的游戏库启动游戏。");
      return;
    }
  }
  pending.add(id);
  updateControls();
  try {
    const response = await fetch("api/launch", {
      method: "POST",
      headers: {"Content-Type": "application/json", "X-Arcade-Token": status.token},
      body: JSON.stringify({game: id})
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "启动请求失败，请重试。");
    if (status) status.games[id] = result;
    announce(result.message);
  } catch (error) {
    announce(error.message || "无法连接本地启动器，请重新打开平台。");
  } finally {
    pending.delete(id);
    updateControls();
    await refreshStatus();
  }
}

function renderFeature() {
  const game = featured[page];
  if (!game) return;
  $("#hero-art").src = "covers/" + (game.feature || game.cover) + ".webp";
  $("#preview").hidden = !game.trailer;
  bindShare($("#share-game"), game);
  feature.dataset.id = game.id;
  $("#hero-name").textContent = game.title;
  metadata($("#hero-meta"), [game.genre, game.mode, game.edition]);
  $("#hero-description").textContent = game.description;
  $(".hero-launch").dataset.game = game.id;
  updateButton($(".hero-launch"));
  $("#page").textContent = (page + 1) + " / " + featured.length;
  feature.hidden = false;
}

function renderLibrary() {
  const words = query.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const visible = catalog.filter(game => {
    const text = [game.title, game.aliases, game.id, game.genre, game.mode, game.edition]
      .filter(Boolean).join(" ").toLocaleLowerCase();
    return words.every(word => text.includes(word));
  });
  $("#count").textContent = visible.length + " 款";
  const cards = visible.map(game => {
    const card = $("#card").content.firstElementChild.cloneNode(true);
    const art = $(".art-link", card);
    art.setAttribute("aria-label", "查看精选 · " + fullName(game));
    art.addEventListener("click", () => {
      choose(game);
      feature.scrollIntoView({block:"center", behavior:matchMedia("(prefers-reduced-motion:reduce)").matches ? "instant" : "smooth"});
      $(".hero-launch").focus({preventScroll:true});
    });
    bindShare($(".share", card), game);
    $(".cover", card).src = "covers/" + game.cover + ".webp";
    if (game.edition) {
      const edition = $(".edition", card);
      edition.textContent = game.edition;
      edition.hidden = false;
    }
    metadata($(".card-meta", card), [game.genre, game.mode]);
    $("h3", card).textContent = game.title;
    $(".desc", card).textContent = game.description;
    const button = $(".launch", card);
    button.dataset.game = game.id;
    updateButton(button);
    return card;
  });
  $("#grid").replaceChildren(...cards);
  $("#empty").textContent = visible.length ? "" : "没有找到匹配的游戏。试试游戏名称或玩法类型。";
  $("#empty").hidden = visible.length > 0;
}

function bindShare(button, game) {
  button.dataset.game = game.id;
  button.title = "复制链接 · " + fullName(game);
  button.setAttribute("aria-label", button.title);
}

async function share(id) {
  const game = catalog.find(item => item.id === id);
  const url = game ? home + "?game=" + encodeURIComponent(game.id) : home;
  try {
    await navigator.clipboard.writeText(url);
    announce((game ? fullName(game) : "游戏库") + "的公开链接已复制");
  } catch {
    const input = $("#manual input");
    input.value = url;
    $("#manual").showModal();
    input.select();
  }
}

function choose(game) {
  page = featured.indexOf(game);
  if (page < 0) page = 0;
  renderFeature();
  history.replaceState(null, "", "?game=" + encodeURIComponent(featured[page].id));
  document.title = fullName(featured[page]) + " · 游匣";
}

let closingTimer;
function leave() {
  clearTimeout(closingTimer);
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  theater.close();
  screenArea.replaceChildren();
  document.body.classList.remove("watching");
  $("#back").disabled = false;
}
function requestLeave() {
  const frame = $("iframe", screenArea);
  if (!frame) return leave();
  if ($("#back").disabled) return;
  $("#back").disabled = true;
  frame.contentWindow.postMessage({type:"arcade:close"}, location.origin);
  closingTimer = setTimeout(leave, 1800);
}

function openGame(game, preview = false) {
  if (!game || theater.open) return;
  $("#active-name").textContent = fullName(game);
  $("#how").hidden = preview;
  $("#how-to").hidden = true;
  $("#how-to").textContent = game.controls;
  $("#how").setAttribute("aria-expanded", "false");
  const medium = document.createElement(preview ? "video" : "iframe");
  if (preview) {
    medium.src = game.trailer;
    medium.controls = true;
    medium.autoplay = true;
    medium.playsInline = true;
    medium.poster = "covers/" + game.feature + ".webp";
  } else {
    medium.title = fullName(game);
    medium.allow = "autoplay; fullscreen; gamepad";
    medium.src = "player.html?game=" + encodeURIComponent(game.id);
  }
  screenArea.replaceChildren(medium);
  document.body.classList.add("watching");
  theater.showModal();
  medium.focus();
}
window.addEventListener("message", event => {
  const frame = $("iframe", screenArea);
  if (!frame || event.origin !== location.origin || event.source !== frame.contentWindow) return;
  if (event.data?.type === "arcade:exit") leave();
  if (event.data?.type === "arcade:ready") frame.contentWindow.focus();
});

$("#back").onclick = requestLeave;
theater.addEventListener("cancel", event => {
  event.preventDefault();
  if (!$("iframe", screenArea)) leave();
});
$("#how").onclick = () => {
  $("#how-to").hidden = !$("#how-to").hidden;
  $("#how").setAttribute("aria-expanded", String(!$("#how-to").hidden));
  $("iframe", screenArea)?.contentWindow.focus();
};
$("#expand-game").hidden = !document.fullscreenEnabled;
$("#expand-game").onclick = async () => {
  if (document.fullscreenElement) await document.exitFullscreen();
  else await screenArea.requestFullscreen().catch(() => {});
  $("iframe", screenArea)?.contentWindow.focus();
};
$("#preview").onclick = () => openGame(featured[page], true);
document.addEventListener("click", event => {
  const copy = event.target.closest("button.share");
  if (copy) share(copy.dataset.game);
  const button = event.target.closest("button.launch");
  if (button && !button.disabled) launch(button.dataset.game);
});
$("#prev").addEventListener("click", () => choose(featured[(page + featured.length - 1) % featured.length]));
$("#next").addEventListener("click", () => choose(featured[(page + 1) % featured.length]));
query.addEventListener("input", renderLibrary);
document.addEventListener("keydown", event => {
  if (!theater.open && event.key === "/" && !event.ctrlKey && !event.altKey && !event.metaKey && document.activeElement !== query) {
    event.preventDefault();
    query.focus();
  }
});

async function start() {
  try {
    const response = await fetch("catalog.json");
    if (!response.ok) throw new Error();
    catalog = await response.json();
    featured = catalog;
    const selected = catalog.find(item => item.id === new URLSearchParams(location.search).get("game"));
    if (selected) choose(selected);
    else renderFeature();
    renderLibrary();
  } catch {
    $("#empty").textContent = "无法加载游戏目录，请检查连接后刷新页面。";
    $("#empty").hidden = false;
  }
  if (online) return;
  await refreshStatus();
  setInterval(() => { if (!document.hidden) refreshStatus(); }, 2200);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshStatus(); });
}
start();
