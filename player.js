"use strict";

const loading = document.querySelector("#loading");
const phase = document.querySelector("#phase");
const canvas = document.querySelector("#canvas");
const progress = document.querySelector("#progress");
let gameEngine;
let ready = false;
let closing = false;
const post = type => parent.postMessage({type}, location.origin);

function fail(message) {
  loading.hidden = false;
  progress.hidden = true;
  phase.textContent = message;
  document.querySelector("button").hidden = false;
  post("arcade:error");
}

async function getPart(hash, size) {
  let error;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch("data/" + hash + ".bin", {
        cache: attempt ? "reload" : "force-cache", signal: AbortSignal.timeout(75000)
      });
      if (!response.ok) throw Error(String(response.status));
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength !== size) throw Error("Incomplete download");
      const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      if (Array.from(sum, v => v.toString(16).padStart(2, "0")).join("") !== hash) {
        throw Error("Invalid game file");
      }
      return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
    } catch (err) {
      error = err;
      await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 480));
    }
  }
  throw error;
}

async function fetchBuild(parts, onProgress) {
  const output = new Uint8Array(parts.length);
  let next = 0;
  async function worker() {
    while (next < parts.parts.length) {
      const i = next++;
      const [hash, size] = parts.parts[i];
      const data = await getPart(hash, size);
      output.set(new Uint8Array(data), i * 4194304);
      onProgress(size);
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  return output;
}

function exit() {
  if (parent === window) location.replace("./");
  else post("arcade:exit");
}

window.addEventListener("message", event => {
  if (event.source !== parent || event.origin !== location.origin || event.data?.type !== "arcade:close") return;
  if (closing) return;
  closing = true;
  if (ready) gameEngine.requestQuit();
  else exit();
});

async function boot() {
  const id = new URLSearchParams(location.search).get("game");
  const [games, packs] = await Promise.all(["catalog.json", "packs.json"].map(async url => {
    const resp = await fetch(url, {cache:"no-cache"});
    if (!resp.ok) throw Error("HTTP " + resp.status);
    return resp.json();
  }));
  const game = games.find(g => g.id === id);
  if (!game || !packs.games[id]) return fail("未找到这个游戏，请返回游戏库刷新。");
  document.title = document.querySelector("#title").textContent = game.title;
  if (game.controls) {
    const controls = document.querySelector("#controls");
    controls.querySelector("div").textContent = game.controls;
    window.addEventListener("keydown", event => {
      if (!ready || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key !== "F1" && (event.key !== "Escape" || controls.hidden)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      controls.hidden = !controls.hidden;
      if (controls.hidden) canvas.focus({preventScroll:true});
    }, true);
    const guide = document.querySelector("#guide");
    guide.textContent = game.controls + "　游戏中按 F1 查看操作。";
    guide.hidden = false;
  }
  loading.style.setProperty("--art", "url(covers/" + (game.feature || game.cover) + ".webp)");
  if (!window.DecompressionStream || !window.WebAssembly || !crypto.subtle || !window.Engine ||
      !document.createElement("canvas").getContext("webgl2")) {
    return fail("请用支持 WebGL 2 的新版浏览器打开，或返回游戏库下载 Windows 版。");
  }

  const total = [...packs.engine.parts, ...packs.games[id].parts].reduce((s, p) => s + p[1], 0);
  let received = 0;
  function advance(size) {
    received += size;
    progress.value = received / total * 100;
    phase.textContent = "正在载入  " + Math.round(progress.value) + "%  ·  " +
      (received/1048576).toFixed(1) + " / " + (total/1048576).toFixed(1) + " MB";
  }
  advance(0);
  gameEngine = new Engine({
    executable:"engine/index", canvas, canvasResizePolicy:2, focusCanvas:true,
    args:["--main-pack", "index.pck"], onExit:exit, ensureCrossOriginIsolationHeaders:false
  });
  const init = fetchBuild(packs.engine, advance).then(async bytes => {
    window.arcadeWasm = new Response(bytes, {headers:{"Content-Type":"application/wasm"}});
    await gameEngine.init("engine/index");
    delete window.arcadeWasm;
  });
  const data = fetchBuild(packs.games[id], advance).then(bytes => gameEngine.preloadFile(bytes, "index.pck"));
  await Promise.all([init, data]);
  phase.textContent = "正在启动游戏…";
  await gameEngine.start();
  ready = true;
  loading.hidden = true;
  canvas.focus();
  post("arcade:ready");
}
window.addEventListener("unhandledrejection", event => {
  if (!ready) fail("浏览器未能启动游戏。请刷新重试，或下载 Windows 版。");
});
boot().catch(error => {
  console.error(error);
  fail("游戏加载失败。请检查网络后重试，或返回游戏库下载 Windows 版。");
});
