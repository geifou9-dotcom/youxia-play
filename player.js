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

// Cache only hash-addressed data. Saves stay in Godot's separate database.
const cachePromise = (async () => {
  try { return await caches.open("youxia-packs-v1"); }
  catch { return null; } // Private browsing or unavailable storage
})();
const altBase = "https://raw.githubusercontent.com/geifou9-dotcom/youxia-play/main/";
const blockSize = 4194304;
let preferAlternate = false;
let hits = 0;
async function valid(bytes, hash, size) {
  if (bytes.byteLength !== size) return false;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, b => b.toString(16).padStart(2, "0")).join("") === hash;
}

// A slow but active transfer should continue. Switch hosts only on a stall or error.
async function download(url, size, retry) {
  const controller = new AbortController();
  let timer;
  function arm(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), ms);
  }
  try {
    arm(retry ? 15000 : 6500);
    const response = await fetch(url, {
      signal:controller.signal, cache:retry ? "reload" : "force-cache",
      credentials:"omit", referrerPolicy:"no-referrer"
    });
    if (!response.ok || !response.body) throw Error("HTTP " + response.status);
    const reader = response.body.getReader();
    const bytes = new Uint8Array(size);
    let offset = 0;
    while (true) {
      arm(12000);
      const {done, value} = await reader.read();
      if (done) break;
      if (offset + value.length > size) {
        controller.abort();
        throw Error("Unexpected size");
      }
      bytes.set(value, offset);
      offset += value.length;
    }
    if (offset !== size) throw Error("Incomplete download");
    return bytes.buffer;
  } finally { clearTimeout(timer); }
}

async function getPart(hash, size) {
  const path = "data/" + hash + ".bin";
  const cache = await cachePromise;
  if (cache) {
    try {
      const cached = await cache.match(path);
      if (cached) {
        const bytes = await cached.arrayBuffer();
        if (await valid(bytes, hash, size)) {
          hits += size;
          return bytes;
        }
        await cache.delete(path);
      }
    } catch { /* Fall back to network. */ }
  }
  let error;
  const firstAlt = preferAlternate && location.hostname === "geifou9-dotcom.github.io";
  const canSwitch = location.hostname === "geifou9-dotcom.github.io";
  for (let attempt = 0; attempt < 3; attempt++) {
    const alternate = canSwitch && (attempt === 1 ? !firstAlt : firstAlt);
    try {
      const bytes = await download((alternate ? altBase : "") + path, size, attempt);
      if (!await valid(bytes, hash, size)) throw Error("Invalid game file");
      if (attempt) preferAlternate = alternate;
      if (cache) cache.put(path, new Response(bytes)).catch(() => {});
      return bytes;
    } catch (err) {
      error = err;
      if (attempt === 1) await new Promise(resolve => setTimeout(resolve, 600));
    }
  }
  throw error;
}

async function fetchBuild(build, onProgress, stream) {
  const output = stream ? null : new Uint8Array(build.length);
  const pending = new Map();
  let next = 0;
  let sent = 0;
  async function worker() {
    while (next < build.parts.length) {
      const i = next++;
      const [hash, size] = build.parts[i];
      const bytes = await getPart(hash, size);
      const pipe = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
      const data = new Uint8Array(await new Response(pipe).arrayBuffer());
      if (data.length !== Math.min(blockSize, build.length - i * blockSize)) throw Error("Bad block length");
      if (stream) {
        pending.set(i, data);
        while (pending.has(sent)) {
          stream.enqueue(pending.get(sent));
          pending.delete(sent++);
        }
      } else {
        output.set(data, i * blockSize);
      }
      onProgress(size);
    }
  }
  const count = navigator.connection?.saveData ? 2 : 4;
  await Promise.all(Array.from({length:Math.min(count, build.parts.length)}, worker));
  if (stream) stream.close();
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
  const [games, packs] = await Promise.all(["catalog.json", "packs.json?v=13"].map(async url => {
    const resp = await fetch(url, {cache:"default"});
    if (!resp.ok) throw Error("HTTP " + resp.status);
    return resp.json();
  }));
  const game = games.find(g => g.id === id);
  if (!game || !packs.games[id]) return fail("未找到这个游戏，请返回游戏库刷新。");
  document.title = document.querySelector("#title").textContent = game.title;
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
    phase.textContent = (hits === received && hits ? "正在读取本地缓存  " : "正在载入  ") + Math.round(progress.value) + "%  ·  " +
      (received/1048576).toFixed(1) + " / " + (total/1048576).toFixed(1) + " MiB";
  }
  advance(0);
  gameEngine = new Engine({
    executable:"engine/index", canvas, canvasResizePolicy:2, focusCanvas:true,
    args:["--main-pack", "index.pck"], onExit:exit, ensureCrossOriginIsolationHeaders:false
  });
  // Feed ordered, verified blocks to Godot while the rest are downloading.
  let wasm;
  const body = new ReadableStream({ start(controller) { wasm = controller; } });
  window.arcadeWasm = new Response(body, {headers:{"Content-Type":"application/wasm"}});
  const init = gameEngine.init("engine/index").finally(() => { delete window.arcadeWasm; });
  const engine = fetchBuild(packs.engine, advance, wasm).catch(err => {
    wasm.error(err);
    throw err;
  });
  const data = fetchBuild(packs.games[id], advance).then(bytes => gameEngine.preloadFile(bytes, "index.pck"));
  await Promise.all([engine, init, data]);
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
