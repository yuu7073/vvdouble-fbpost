// 測試用的假環境：假資料庫、假 Dropbox、假 Meta。mcp.test.js 與擴充的端對端測試共用。
"use strict";
const sharp = require("sharp");
const makeMcp = require("../mcp");
const ok = (c, name) => { if (!c) throw new Error("world check failed: " + name); };

// ---------- 假資料庫（行為比照 Realtime Database：不收 undefined、null 代表刪除） ----------
function fakeDb() {
  const root = {};
  const clean = (v) => {
    if (v === undefined) throw new Error("RTDB: undefined 不能寫入");
    if (v === null) return null;
    if (Array.isArray(v)) { const o = v.map(clean); return o; }
    if (typeof v === "object") { const o = {}; for (const [k, x] of Object.entries(v)) { const c = clean(x); if (c !== null && !(typeof c === "object" && !Array.isArray(c) && !Object.keys(c).length)) o[k] = c; } return o; }
    return v;
  };
  const parts = (p) => p.split("/").filter(Boolean);
  const getAt = (p) => parts(p).reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), root);
  const setAt = (p, v) => {
    const ks = parts(p); let o = root;
    for (let i = 0; i < ks.length - 1; i++) { if (typeof o[ks[i]] !== "object" || o[ks[i]] === null) o[ks[i]] = {}; o = o[ks[i]]; }
    const c = clean(v);
    if (c === null || (typeof c === "object" && !Array.isArray(c) && !Object.keys(c).length)) delete o[ks[ks.length - 1]]; else o[ks[ks.length - 1]] = c;
  };
  let n = 0;
  const ref = (p) => ({
    key: parts(p).pop(),
    child: (k) => ref(p + "/" + k),
    get: async () => { const v = getAt(p); const val = v === undefined ? null : JSON.parse(JSON.stringify(v)); return { exists: () => val !== null, val: () => val }; },
    set: async (v) => setAt(p, v),
    update: async (u) => { for (const [k, v] of Object.entries(u)) setAt(p + "/" + k, v); },
    remove: async () => setAt(p, null),
    push: async (v) => { const k = "-J" + String(++n).padStart(4, "0"); setAt(p + "/" + k, v); return ref(p + "/" + k); },
    transaction: async (fn) => { const cur = getAt(p); const nv = fn(cur === undefined ? null : cur); if (nv === undefined) return { committed: false }; setAt(p, nv); return { committed: true }; },
  });
  return { ref, _root: root };
}

// ---------- 測試素材 ----------
function mp4(seconds, ver) {
  const b = Buffer.alloc(200);
  b.write("ftypisom", 4, "latin1"); b.write("moov", 36, "latin1"); b.write("mvhd", 44, "latin1");
  if (ver === 1) { b[48] = 1; b.writeUInt32BE(1000, 44 + 24); b.writeBigUInt64BE(BigInt(Math.round(seconds * 1000)), 44 + 28); }
  else { b.writeUInt32BE(600, 44 + 16); b.writeUInt32BE(Math.round(seconds * 600), 44 + 20); }
  return b;
}

async function world(opt) {
  opt = opt || {};
  const clock = { t: 1800000000000 };
  const D = fakeDb();
  const DEPT = "/「VV DOUBLE TEAM 」團隊資料夾/官網部門";
  const png = await sharp({ create: { width: 1080, height: 1920, channels: 4, background: { r: 200, g: 60, b: 90, alpha: 0.5 } } }).png().toBuffer();
  const bigPng = await sharp({ create: { width: 2160, height: 3840, channels: 3, background: "#336699" } }).png().toBuffer();
  const jpg = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#ddeeff" } }).jpeg().toBuffer();
  const files = Object.assign({
    [DEPT + "/行銷部週末素材交接/2026/12月/1224/限動/門市01.png"]: png,
    [DEPT + "/行銷部週末素材交接/2026/12月/1224/限動/門市02.png"]: bigPng,
    [DEPT + "/行銷部週末素材交接/2026/12月/1224/限動/暢滯銷01.mp4"]: mp4(21.5),
    [DEPT + "/行銷部週末素材交接/2026/12月/1224/限動/1225預告.jpg"]: jpg,
    [DEPT + "/行銷部週末素材交接/2026/12月/1224/限動/說明.txt"]: Buffer.from("x"),
    [DEPT + "/行銷部週末素材交接/2026/12月/1224/知識型貼文/vvpost_vol19_01.jpg"]: jpg,
    [DEPT + "/行銷部週末素材交接/2026/12月/1224/知識型貼文/vvpost_vol19_02.jpg"]: jpg,
    [DEPT + "/行銷部週末素材交接/2026/12月/1224/知識型貼文/vvpost_vol19_03.jpg"]: jpg,
    [DEPT + "/long/太長.mp4"]: mp4(75, 1),
  }, opt.files || {});
  const cfg = { metaToken: "PAGE_TOKEN", pageId: "1211", pageName: "VV Double", dropboxRefresh: "r", dropboxRoot: DEPT.toLowerCase() + "/★1217", mcpKeyHash: "" };
  const calls = [];
  const meta = { n: 0, igPolls: opt.igPolls || 0, failOn: opt.failOn || null, served: [] };

  const dbxRpc = async (c, path, json) => {
    if (path === "/files/list_folder") {
      const base = json.path.toLowerCase() + "/";
      const names = new Map();
      Object.keys(files).forEach((f) => { if (f.toLowerCase().startsWith(base)) { const rest = f.slice(base.length); const first = rest.split("/")[0]; names.set(first, rest.includes("/") ? "folder" : "file"); } });
      if (!names.size) throw new Error("Dropbox /files/list_folder 409 path/not_found");
      return { entries: [...names].map(([name, tag]) => ({ ".tag": tag, name, path_display: json.path + "/" + name, path_lower: (json.path + "/" + name).toLowerCase(), size: tag === "file" ? files[Object.keys(files).find((k) => k.toLowerCase() === (json.path + "/" + name).toLowerCase())].length : undefined })), has_more: false };
    }
    if (path === "/files/get_metadata") {
      const k = Object.keys(files).find((f) => f.toLowerCase() === json.path.toLowerCase());
      if (!k) throw new Error("Dropbox /files/get_metadata 409 path/not_found");
      return { ".tag": "file", name: k.split("/").pop(), path_display: k, size: files[k].length };
    }
    if (path === "/files/get_thumbnail_batch") return { entries: json.entries.map(() => ({ ".tag": "success", thumbnail: "AAAA" })) };
    throw new Error("unexpected dbx " + path);
  };
  const dbxDownload = async (c, path) => { const k = Object.keys(files).find((f) => f.toLowerCase() === path.toLowerCase()); if (!k) throw new Error("not_found " + path); calls.push("dbx:download:" + k.split("/").pop()); return files[k]; };

  let mcp;
  const J = (o, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => o });
  const fetchFn = async (url, init) => {
    const u = new URL(url); const p = u.pathname.replace("/v21.0", "");
    const method = (init && init.method) || "GET";
    const f = {};
    if (init && init.body && typeof init.body.forEach === "function") init.body.forEach((v, k) => { f[k] = v; });
    const tok = f.access_token || u.searchParams.get("access_token") || ((init && init.headers && init.headers.Authorization) || "").replace("OAuth ", "");
    if (tok !== "PAGE_TOKEN") return J({ error: { message: "bad token", code: 190 } }, 400);
    const tag = method + " " + p + (f.upload_phase ? ":" + f.upload_phase : "") + (f.media_type ? ":" + f.media_type : "") + (f.is_carousel_item ? ":child" : "");
    calls.push(tag);
    if (meta.failOn && meta.failOn(tag, f)) return J({ error: { message: "模擬失敗", code: 100, error_subcode: 33 } }, 400);
    if (u.hostname === "rupload.facebook.com") { ok(init.headers.file_size === String(init.body.length) && init.headers.offset === "0", "rupload headers"); return J({ success: true }); }
    if (p === "/1211" && method === "GET") return J(u.searchParams.get("fields").includes("instagram") ? { instagram_business_account: { id: "ig1", username: "vvdoubleofficial" }, id: "1211" } : { id: "1211", name: "VV Double" });
    if (p === "/1211/photos") { ok(f.published === "false" && f.source && f.source.type === "image/jpeg", "FB 照片以未發布 JPEG 上傳"); return J({ id: "ph" + ++meta.n }); }
    if (p === "/1211/photo_stories") return J({ success: true, post_id: "fbs" + ++meta.n });
    if (p === "/1211/video_stories") return f.upload_phase === "start" ? J({ video_id: "v" + ++meta.n, upload_url: "https://rupload.facebook.com/video-upload/v21.0/v" + meta.n }) : J({ success: true, post_id: "fbv" + ++meta.n });
    if (p === "/1211/feed") { meta.feed = f; return J({ id: "1211_" + ++meta.n }); }
    if (p === "/ig1/content_publishing_limit") return J({ data: [{ quota_usage: 3, config: { quota_total: 100 } }] });
    if (p === "/ig1/media") {
      if (f.image_url) {
        // 模擬 Meta 來抓圖：一定要拿到合法的 JPEG
        const q = new URL(f.image_url);
        const res = { code: 0, h: {}, body: null, status(c) { this.code = c; return this; }, set(k, v) { this.h[k] = v; }, send(b) { this.body = b; return this; } };
        await mcp.serveMedia(cfg, { query: { m: q.searchParams.get("m") } }, res);
        const m = res.body && res.code === 200 ? await sharp(res.body).metadata() : {};
        meta.served.push({ code: res.code, format: m.format, w: m.width, h: m.height, type: res.h["Content-Type"] });
        if (m.format !== "jpeg") return J({ error: { message: "Only photo or video can be accepted as media type.", code: 9004 } }, 400);
      }
      const id = "c" + ++meta.n;
      return J(f.upload_type === "resumable" ? { id, uri: "https://rupload.facebook.com/ig-api-upload/v21.0/" + id } : { id });
    }
    if (/^\/c\d+$/.test(p)) { if (meta.igPolls > 0) { meta.igPolls--; return J({ status_code: "IN_PROGRESS" }); } return J({ status_code: "FINISHED" }); }
    if (p === "/ig1/media_publish") { meta.pub = (meta.pub || []).concat(f.creation_id); return J({ id: "igm" + ++meta.n }); }
    if (/^\/igm\d+$/.test(p)) return J({ permalink: "https://www.instagram.com/p/TEST/" });
    return J({ error: { message: "unexpected " + tag } }, 400);
  };

  mcp = makeMcp({ db: () => D, cfgRef: () => D.ref("/fbpost/config"), GRAPH: "https://graph.facebook.com/v21.0", fnUrl: "https://fn.example/fbpost", fetch: fetchFn, dbxRpc, dbxDownload, sharp: () => sharp, now: () => clock.t, sleep: async (ms) => { clock.t += ms; } });
  const k = mcp.newKey(); cfg.mcpKeyHash = k.hash;
  const call = async (body, key, ip) => {
    const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(o) { this.body = o; return this; } };
    await mcp.handle(cfg, { body, headers: { "x-forwarded-for": ip || "1.1.1.1" }, get: (h) => (h === "X-Mcp-Key" ? (key === undefined ? k.key : key) : "") }, res, "test");
    return res;
  };
  return { mcp, cfg, D, calls, meta, clock, call, key: k.key, DEPT, files };
}

module.exports = { world, mp4, fakeDb };
