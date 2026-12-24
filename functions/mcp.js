// VV DOUBLE · FB 貼文工具 · 「VV 發文」Claude 擴充用的發布模組
// 擴充（Vivian 電腦上的 Claude 桌面版）→ 這裡（專用金鑰驗證）→ Dropbox 取檔 → Meta 發布到 FB 粉專與 IG
// 權杖全部留在後端（/fbpost/config），擴充只拿得到發布結果，拿不到任何權杖。
"use strict";
const crypto = require("crypto");

const IMG_RE = /\.(jpe?g|png|webp|gif)$/i;
const VID_RE = /\.(mp4|mov|m4v)$/i;
const ACTIONS = new Set(["mcpStatus", "mcpList", "mcpPreview", "mcpPublish", "mcpJobs", "mcpCancel", "mcpRetry"]);
const MAX_FILES = 20;
const STORY_MAX_SEC = 60;
const IG_IMG_MAX = 8 * 1024 * 1024;
const MEDIA_TTL = 45 * 60000;
const LOCK_MS = 6 * 60000;

function makeMcp(deps) {
  const { db, GRAPH, dbxRpc, dbxDownload, fnUrl } = deps;
  const fetchFn = deps.fetch;
  const now = deps.now || (() => Date.now());
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const getSharp = deps.sharp;
  const jobsRef = () => db().ref("/fbpost/mcpJobs");

  // ---------- 金鑰 ----------
  const hashKey = (k) => crypto.createHash("sha256").update(String(k)).digest("hex");
  function newKey() {
    const key = "vvp_" + crypto.randomBytes(32).toString("base64url");
    return { key, hash: hashKey(key) };
  }
  async function checkKey(cfg, req) {
    const fwd = String((req.headers && req.headers["x-forwarded-for"]) || req.ip || "").split(",")[0].trim() || "unknown";
    const ipk = crypto.createHash("sha256").update(fwd).digest("hex").slice(0, 24);
    const ref = db().ref("/fbpost/mcpAuth/" + ipk);
    const snap = await ref.get();
    const s = (snap.exists() ? snap.val() : {}) || {};
    const t = now();
    if (s.lockedUntil && s.lockedUntil > t) return { ok: false, code: 429, error: "嘗試次數過多，請 15 分鐘後再試" };
    const key = (req.get && req.get("X-Mcp-Key")) || "";
    const want = cfg.mcpKeyHash || "";
    let ok = false;
    if (want && key) {
      const a = Buffer.from(hashKey(key), "hex"), b = Buffer.from(String(want), "hex");
      ok = a.length === b.length && crypto.timingSafeEqual(a, b);
    }
    if (ok) { if (s.fails) await ref.remove(); return { ok: true }; }
    const fresh = s.firstAt && t - s.firstAt < 15 * 60000;
    const fails = (fresh ? (s.fails || 0) : 0) + 1;
    await ref.set({ fails, firstAt: fresh ? s.firstAt : t, lockedUntil: fails >= 5 ? t + 15 * 60000 : null });
    return { ok: false, code: 401, error: want ? "金鑰不正確" : "尚未產生擴充金鑰" };
  }

  // ---------- 路徑（只允許「官網部門」底下） ----------
  function deptRoot(cfg) {
    const r = String(cfg.dropboxRoot || "");
    const i = r.indexOf("/官網部門");
    if (i < 0) throw new Error("Dropbox 根目錄尚未設定（找不到「官網部門」）");
    return r.slice(0, i + 5);
  }
  function normPath(cfg, p) {
    const dept = deptRoot(cfg);
    let s = String(p || "").normalize("NFC").trim().replace(/\\/g, "/");
    s = s.replace(/^ns:\d+\/\//, "/").replace(/\/+/g, "/").replace(/\/$/, "");
    if (s.split("/").some((x) => x === ".." || x === ".")) throw new Error("路徑不合法");
    const low = s.toLowerCase(), dl = dept.toLowerCase();
    if (low === dl || low.startsWith(dl + "/")) return dept + s.slice(dept.length);
    const k = low.indexOf("/官網部門/");
    if (k >= 0) return dept + s.slice(k + 5);
    if (low === "/官網部門" || low === "官網部門" || s === "") return dept;
    if (low.startsWith("官網部門/")) return dept + s.slice(4);
    return dept + (s.startsWith("/") ? s : "/" + s);
  }
  function relPath(cfg, full) {
    const dept = deptRoot(cfg);
    const f = String(full || "");
    return f.toLowerCase().startsWith(dept.toLowerCase()) ? f.slice(dept.length).replace(/^\//, "") : f;
  }
  const kindOf = (name) => (IMG_RE.test(name) ? "image" : VID_RE.test(name) ? "video" : "");
  const natSort = (a, b) => a.name.localeCompare(b.name, "zh-Hant", { numeric: true });

  async function listFolder(cfg, path) {
    let j = await dbxRpc(cfg, "/files/list_folder", { path, limit: 2000, include_non_downloadable_files: false });
    let entries = j.entries || [];
    while (j.has_more) { j = await dbxRpc(cfg, "/files/list_folder/continue", { cursor: j.cursor }); entries = entries.concat(j.entries || []); }
    const folders = entries.filter((e) => e[".tag"] === "folder").map((e) => ({ name: e.name, path: relPath(cfg, e.path_display || e.path_lower) })).sort(natSort);
    const files = entries.filter((e) => e[".tag"] === "file").map((e) => ({ name: e.name, path: relPath(cfg, e.path_display || e.path_lower), full: e.path_display || e.path_lower, size: e.size, type: kindOf(e.name) })).sort(natSort);
    return { folders, files };
  }
  async function resolveFiles(cfg, body) {
    let out = [];
    if (body.folder) {
      const l = await listFolder(cfg, normPath(cfg, body.folder));
      out = l.files.filter((f) => f.type);
      if (!out.length) throw new Error("這個資料夾裡沒有圖片或影片");
    } else {
      const list = Array.isArray(body.files) ? body.files : [];
      if (!list.length) throw new Error("沒有指定檔案或資料夾");
      for (const p of list) {
        const full = normPath(cfg, p);
        const m = await dbxRpc(cfg, "/files/get_metadata", { path: full });
        if (m[".tag"] !== "file") throw new Error("不是檔案：" + relPath(cfg, full));
        const type = kindOf(m.name);
        if (!type) throw new Error("不支援的檔案類型：" + m.name);
        out.push({ name: m.name, path: relPath(cfg, m.path_display || full), full: m.path_display || full, size: m.size, type });
      }
    }
    if (out.length > MAX_FILES) throw new Error(`一次最多 ${MAX_FILES} 個檔案（這次有 ${out.length} 個）`);
    return out;
  }

  // ---------- 圖片／影片 ----------
  async function toJpeg(buf) {
    const sharp = getSharp();
    const meta = await sharp(buf, { failOn: "none" }).metadata();
    const rotated = meta.orientation && meta.orientation >= 5;
    const w0 = rotated ? meta.height : meta.width, h0 = rotated ? meta.width : meta.height;
    const fits = w0 <= 1440 && h0 <= 2560;
    if (meta.format === "jpeg" && fits && buf.length <= IG_IMG_MAX && (!meta.orientation || meta.orientation === 1)) return { buf, width: w0, height: h0, converted: false };
    let q = 92, out;
    for (;;) {
      out = await sharp(buf, { failOn: "none" }).rotate().flatten({ background: "#ffffff" })
        .resize({ width: 1440, height: 2560, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: q, chromaSubsampling: "4:4:4" }).toBuffer({ resolveWithObject: true });
      if (out.data.length <= IG_IMG_MAX || q <= 70) break;
      q -= 6;
    }
    return { buf: out.data, width: out.info.width, height: out.info.height, converted: true };
  }
  function mp4Seconds(buf) {
    // 找 moov 裡的 mvhd：timescale 與 duration
    let i = buf.indexOf("mvhd", 0, "latin1");
    if (i < 4) return 0;
    const ver = buf[i + 4];
    try {
      if (ver === 1) { const ts = buf.readUInt32BE(i + 24); const d = Number(buf.readBigUInt64BE(i + 28)); return ts ? d / ts : 0; }
      const ts = buf.readUInt32BE(i + 16), d = buf.readUInt32BE(i + 20);
      return ts ? d / ts : 0;
    } catch (e) { return 0; }
  }

  // ---------- Meta ----------
  function gErr(path, r, j) {
    const e = (j && j.error) || {};
    const msg = e.error_user_msg || e.message || (j && j.debug_info && j.debug_info.message) || ("HTTP " + r.status);
    const code = e.code ? `（代碼 ${e.code}${e.error_subcode ? "/" + e.error_subcode : ""}）` : "";
    return new Error(`Meta ${path.replace(/\d{6,}/g, "…")}：${msg}${code}`);
  }
  async function gGet(token, path, params) {
    const u = new URL(GRAPH + path);
    Object.entries(params || {}).forEach(([k, v]) => u.searchParams.set(k, v));
    u.searchParams.set("access_token", token);
    const r = await fetchFn(u.toString());
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw gErr(path, r, j);
    return j;
  }
  async function gPost(token, path, fields, file) {
    const fd = new FormData();
    Object.entries(fields || {}).forEach(([k, v]) => { if (v !== undefined && v !== null) fd.append(k, typeof v === "string" ? v : JSON.stringify(v)); });
    fd.append("access_token", token);
    if (file) fd.append("source", new Blob([file.buf], { type: file.mime || "image/jpeg" }), file.name || "image.jpg");
    const r = await fetchFn(GRAPH + path, { method: "POST", body: fd });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw gErr(path, r, j);
    return j;
  }
  async function rupload(token, url, buf) {
    const r = await fetchFn(url, { method: "POST", headers: { Authorization: "OAuth " + token, offset: "0", file_size: String(buf.length), "Content-Type": "application/octet-stream" }, body: buf });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error || j.success === false || j.debug_info) throw gErr("/上傳影片", r, j);
    return j;
  }
  async function igAccount(cfg) {
    if (cfg.igId) return { id: cfg.igId, username: cfg.igUser || "" };
    const j = await gGet(cfg.metaToken, "/" + cfg.pageId, { fields: "instagram_business_account{id,username}" });
    const a = j.instagram_business_account;
    if (!a || !a.id) throw new Error("這個粉專沒有連結 Instagram 商業帳號");
    cfg.igId = a.id; cfg.igUser = a.username || "";
    await deps.cfgRef().update({ igId: a.id, igUser: a.username || "" });
    return { id: a.id, username: a.username || "" };
  }
  async function igWait(token, containerId, ctx, minLeft) {
    for (;;) {
      const j = await gGet(token, "/" + containerId, { fields: "status_code,status" });
      if (j.status_code === "FINISHED" || j.status_code === "PUBLISHED") return true;
      if (j.status_code === "ERROR" || j.status_code === "EXPIRED") throw new Error("IG 處理失敗：" + (j.status || j.status_code));
      if (ctx.left() < (minLeft || 12000)) return false;
      await sleep(4000);
    }
  }
  async function mediaUrl(full) {
    const token = crypto.randomBytes(24).toString("hex");
    await db().ref("/fbpost/mcpMedia/" + token).set({ path: full, exp: now() + MEDIA_TTL });
    return { token, url: fnUrl + "?m=" + token };
  }
  async function serveMedia(cfg, req, res) {
    const token = String((req.query && req.query.m) || "");
    if (!/^[a-f0-9]{48}$/.test(token)) return res.status(404).send("not found");
    const snap = await db().ref("/fbpost/mcpMedia/" + token).get();
    const v = snap.exists() ? snap.val() : null;
    if (!v || !v.path || v.exp < now()) return res.status(404).send("not found");
    const buf = await dbxDownload(cfg, v.path);
    const j = await toJpeg(buf);
    res.set("Content-Type", "image/jpeg");
    res.set("Cache-Control", "private, max-age=600");
    res.set("X-Robots-Tag", "noindex");
    return res.status(200).send(j.buf);
  }
  async function sweepMedia() {
    const snap = await db().ref("/fbpost/mcpMedia").get();
    if (!snap.exists()) return;
    const t = now(), upd = {};
    Object.entries(snap.val()).forEach(([k, v]) => { if (!v || !v.exp || v.exp < t) upd[k] = null; });
    if (Object.keys(upd).length) await db().ref("/fbpost/mcpMedia").update(upd);
  }
  async function sweepAuth() {
    // 金鑰錯誤紀錄：超過一天的清掉，避免無限累積
    const snap = await db().ref("/fbpost/mcpAuth").get();
    if (!snap.exists()) return;
    const t = now(), upd = {};
    Object.entries(snap.val()).forEach(([k, v]) => { if (!v || !v.firstAt || v.firstAt < t - 86400000) upd[k] = null; });
    if (Object.keys(upd).length) await db().ref("/fbpost/mcpAuth").update(upd);
  }

  // ---------- 工作（限動／貼文） ----------
  const tgt = () => ({ state: "pending" });
  function buildJob(body, files) {
    const kind = body.kind === "post" ? "post" : "story";
    const want = Array.isArray(body.targets) && body.targets.length ? body.targets : ["fb", "ig"];
    const targets = { fb: want.includes("fb"), ig: want.includes("ig") };
    if (!targets.fb && !targets.ig) throw new Error("沒有指定發布平台");
    const t = now();
    const scheduledAt = Number(body.scheduledAt) > t + 60000 ? Number(body.scheduledAt) : 0;
    const job = { kind, targets, caption: String(body.caption || ""), scheduledAt, createdAt: t, status: "queued", note: String(body.note || "").slice(0, 200) };
    job.items = files.map((f) => {
      const it = { path: f.full, name: f.name, type: f.type, size: f.size };
      if (kind === "story") { if (targets.fb) it.fb = tgt(); if (targets.ig) it.ig = tgt(); }
      return it;
    });
    if (kind === "post") { job.post = {}; if (targets.fb) job.post.fb = tgt(); if (targets.ig) job.post.ig = tgt(); }
    return job;
  }
  function jobTargets(job) {
    const out = [];
    if (job.kind === "post") { ["fb", "ig"].forEach((k) => { if (job.post && job.post[k]) out.push(job.post[k]); }); }
    else (job.items || []).forEach((it) => ["fb", "ig"].forEach((k) => { if (it[k]) out.push(it[k]); }));
    return out;
  }
  function settle(job) {
    const ts = jobTargets(job);
    const open = ts.some((x) => ["pending", "uploading", "processing"].includes(x.state));
    if (job.status === "canceled") return job.status;
    if (open) return "queued";
    const done = ts.filter((x) => x.state === "done").length;
    if (done === ts.length) return "done";
    return done ? "partial" : "failed";
  }
  function publicJob(cfg, id, job) {
    const view = (x) => (x ? { state: x.state, id: x.id || "", url: x.url || "", error: x.err || "" } : undefined);
    const o = { id, kind: job.kind, status: job.status, targets: Object.keys(job.targets || {}).filter((k) => job.targets[k]), scheduledAt: job.scheduledAt || 0, createdAt: job.createdAt, finishedAt: job.finishedAt || 0, note: job.note || "", caption: job.caption || "" };
    o.items = (job.items || []).map((it) => ({ name: it.name, path: relPath(cfg, it.path), type: it.type, fb: view(it.fb), ig: view(it.ig) }));
    if (job.post) o.post = { fb: view(job.post.fb), ig: view(job.post.ig) };
    return o;
  }

  function validate(kind, files, targets) {
    const warn = [], block = [];
    if (kind === "post") {
      if (files.some((f) => f.type === "video")) block.push("貼文目前只支援圖片（Reels／影片貼文尚未支援）");
      if (targets.ig && files.length > 10) block.push(`IG 輪播最多 10 張（這次 ${files.length} 張）`);
    }
    files.forEach((f) => {
      if (f.type === "video" && f.size > 100 * 1024 * 1024) block.push(`${f.name}：影片超過 100MB`);
      if (f.type === "image" && f.size > 30 * 1024 * 1024) block.push(`${f.name}：圖片超過 30MB`);
    });
    return { warn, block };
  }

  // 單一目標的流程都遵守同一條規則：呼叫「真的會發出去」的那一支 API 之前先把狀態存成 working。
  // 如果上次停在 working（不知道有沒有發出去），一律標成 unknown，不自動重試，避免重複發。
  async function runJob(cfg, id, job, ctx) {
    const token = cfg.metaToken, page = cfg.pageId;
    const ref = jobsRef().child(id);
    const save = async () => { await ref.update({ items: job.items || null, post: job.post || null, status: job.status, running: job.running || null, finishedAt: job.finishedAt || null }); };
    const cache = new Map();
    const load = async (it) => {
      if (cache.has(it.path)) return cache.get(it.path);
      const raw = await dbxDownload(cfg, it.path);
      let v;
      if (it.type === "image") { const j = await toJpeg(raw); v = { buf: j.buf, width: j.width, height: j.height }; }
      else v = { buf: raw, sec: mp4Seconds(raw) };
      cache.clear(); cache.set(it.path, v); // 一次只留一個檔，省記憶體
      return v;
    };
    const stale = (x) => { if (x.state === "working") { x.state = "unknown"; x.err = "上次執行中斷，無法確認是否已發出，請到粉專／IG 確認後再決定要不要重發"; return true; } return false; };
    const fail = (x, e) => { x.state = "error"; x.err = String((e && e.message) || e).slice(0, 400); };
    let ig = null;
    const igAcc = async () => (ig || (ig = await igAccount(cfg)));

    if (job.kind === "story") {
      for (const it of job.items) {
        // --- FB ---
        if (it.fb && !["done", "error", "unknown", "canceled"].includes(it.fb.state) && !stale(it.fb)) {
          if (ctx.left() < 20000) return "more";
          try {
            const m = await load(it);
            if (it.type === "image") {
              const up = await gPost(token, `/${page}/photos`, { published: "false" }, { buf: m.buf, mime: "image/jpeg", name: it.name.replace(/\.\w+$/, "") + ".jpg" });
              it.fb.state = "working"; await save();
              const j = await gPost(token, `/${page}/photo_stories`, { photo_id: String(up.id) });
              it.fb.id = String(j.post_id || j.id || ""); it.fb.state = "done";
            } else {
              if (m.sec > STORY_MAX_SEC + 0.5) throw new Error(`影片長度 ${Math.round(m.sec)} 秒，超過限動上限 ${STORY_MAX_SEC} 秒`);
              const st = await gPost(token, `/${page}/video_stories`, { upload_phase: "start" });
              it.fb.state = "uploading"; await save();
              await rupload(token, st.upload_url, m.buf);
              it.fb.state = "working"; await save();
              const j = await gPost(token, `/${page}/video_stories`, { upload_phase: "finish", video_id: String(st.video_id) });
              it.fb.id = String(j.post_id || st.video_id || ""); it.fb.state = "done";
            }
          } catch (e) { fail(it.fb, e); }
          await save();
        }
        // --- IG ---
        if (it.ig && !["done", "error", "unknown", "canceled"].includes(it.ig.state) && !stale(it.ig)) {
          if (ctx.left() < 25000 && it.ig.state !== "processing") return "more";
          try {
            const acc = await igAcc();
            if (it.ig.state !== "processing") {
              if (it.type === "image") {
                const mu = await mediaUrl(it.path);
                const c = await gPost(token, `/${acc.id}/media`, { media_type: "STORIES", image_url: mu.url });
                it.ig.containerId = String(c.id);
              } else {
                const m = await load(it);
                if (m.sec > STORY_MAX_SEC + 0.5) throw new Error(`影片長度 ${Math.round(m.sec)} 秒，超過限動上限 ${STORY_MAX_SEC} 秒`);
                const c = await gPost(token, `/${acc.id}/media`, { media_type: "STORIES", upload_type: "resumable" });
                it.ig.state = "uploading"; await save();
                const uri = c.uri || `https://rupload.facebook.com/ig-api-upload/${GRAPH.split("/").pop()}/${c.id}`;
                await rupload(token, uri, m.buf);
                it.ig.containerId = String(c.id);
              }
              it.ig.state = "processing"; await save();
            }
            const ready = await igWait(token, it.ig.containerId, ctx);
            if (!ready) { await save(); return "more"; }
            it.ig.state = "working"; await save();
            const p = await gPost(token, `/${acc.id}/media_publish`, { creation_id: it.ig.containerId });
            it.ig.id = String(p.id || ""); it.ig.state = "done";
          } catch (e) { fail(it.ig, e); }
          await save();
        }
      }
      return "end";
    }

    // --- 貼文（圖片；一張或多張） ---
    const pf = job.post.fb, pi = job.post.ig;
    if (pf && !["done", "error", "unknown", "canceled"].includes(pf.state) && !stale(pf)) {
      if (ctx.left() < 30000) return "more";
      try {
        const ids = [];
        for (const it of job.items) {
          const m = await load(it);
          const up = await gPost(token, `/${page}/photos`, { published: "false" }, { buf: m.buf, mime: "image/jpeg", name: it.name.replace(/\.\w+$/, "") + ".jpg" });
          ids.push(String(up.id));
        }
        pf.state = "working"; await save();
        const j = await gPost(token, `/${page}/feed`, { message: job.caption || "", published: "true", attached_media: ids.map((x) => ({ media_fbid: x })) });
        pf.id = String(j.id || ""); pf.state = "done";
        try { await db().ref("/fbpost/posts").push({ message: job.caption || "", link: "", photoIds: ids, type: "mcp", imageCount: ids.length, by: "VV 發文", postId: pf.id, scheduledAt: job.scheduledAt || 0, status: "published", createdAt: job.createdAt, publishedAt: now() }); } catch (e) {}
      } catch (e) { fail(pf, e); }
      await save();
    }
    if (pi && !["done", "error", "unknown", "canceled"].includes(pi.state) && !stale(pi)) {
      if (ctx.left() < 30000 && pi.state !== "processing") return "more";
      try {
        const acc = await igAcc();
        if (pi.state !== "processing") {
          if (job.items.length === 1) {
            const mu = await mediaUrl(job.items[0].path);
            const c = await gPost(token, `/${acc.id}/media`, { image_url: mu.url, caption: job.caption || "" });
            pi.containerId = String(c.id);
          } else {
            const kids = [];
            for (const it of job.items) {
              const mu = await mediaUrl(it.path);
              const c = await gPost(token, `/${acc.id}/media`, { image_url: mu.url, is_carousel_item: "true" });
              kids.push(String(c.id));
            }
            for (const k of kids) { const ok = await igWait(token, k, ctx, 5000); if (!ok) throw new Error("IG 圖片處理逾時，請稍後按重試"); }
            const c = await gPost(token, `/${acc.id}/media`, { media_type: "CAROUSEL", children: kids.join(","), caption: job.caption || "" });
            pi.containerId = String(c.id);
          }
          pi.state = "processing"; await save();
        }
        const ready = await igWait(token, pi.containerId, ctx);
        if (!ready) { await save(); return "more"; }
        pi.state = "working"; await save();
        const p = await gPost(token, `/${acc.id}/media_publish`, { creation_id: pi.containerId });
        pi.id = String(p.id || ""); pi.state = "done";
        try { const pl = await gGet(token, "/" + pi.id, { fields: "permalink" }); if (pl.permalink) pi.url = pl.permalink; } catch (e) {}
      } catch (e) { fail(pi, e); }
      await save();
    }
    return "end";
  }

  async function runJobs(cfg, opt) {
    opt = opt || {};
    const deadline = opt.deadline || now() + 45000;
    const ctx = { left: () => deadline - now() };
    if (!cfg.metaToken || !cfg.pageId) return { ran: [] };
    const snap = await jobsRef().get();
    const ran = [];
    const all = Object.entries(snap.exists() ? snap.val() : {}).filter(([, j]) => j && j.createdAt).sort((a, b) => (a[1].scheduledAt || a[1].createdAt) - (b[1].scheduledAt || b[1].createdAt));
    for (const [id, j0] of all) {
      if (opt.onlyId && id !== opt.onlyId) continue;
      const t = now();
      if (j0.status !== "queued") { if (!opt.onlyId && j0.createdAt < t - 30 * 86400000) await jobsRef().child(id).remove(); continue; }
      if ((j0.scheduledAt || 0) > t) continue;
      if (ctx.left() < 20000) break;
      // 鎖：同一份工作同時間只會有一個執行者
      const tx = await jobsRef().child(id).child("running").transaction((cur) => (cur && t - cur < LOCK_MS ? undefined : t));
      if (!tx.committed) continue;
      const fresh = await jobsRef().child(id).get();
      const job = fresh.val();
      if (!job || job.status !== "queued") { await jobsRef().child(id).child("running").remove(); continue; }
      job.running = t; job.items = job.items || [];
      try { await runJob(cfg, id, job, ctx); }
      catch (e) { job.lastError = String(e.message || e).slice(0, 300); }
      job.running = null;
      job.status = settle(job);
      if (job.status !== "queued") job.finishedAt = now();
      await jobsRef().child(id).update({ items: job.items || null, post: job.post || null, status: job.status, running: null, finishedAt: job.finishedAt || null, lastError: job.lastError || null });
      ran.push({ id, status: job.status });
    }
    try { await sweepMedia(); if (!opt.onlyId) await sweepAuth(); } catch (e) {}
    return { ran };
  }

  // ---------- 對外動作 ----------
  async function handle(cfg, req, res, version) {
    const auth = await checkKey(cfg, req);
    if (!auth.ok) return res.status(auth.code).json({ error: auth.error });
    const body = req.body || {};
    const action = body.action;
    const started = now();
    try {
      switch (action) {
        case "mcpStatus": {
          const out = { version, meta: !!(cfg.metaToken && cfg.pageId), page: { id: cfg.pageId || "", name: cfg.pageName || "" }, dropbox: !!cfg.dropboxRefresh, root: "", ig: null, igPublish: { ok: false, error: "" }, fbPage: { ok: false, error: "" }, pending: 0 };
          try { out.root = deptRoot(cfg); } catch (e) { out.rootError = e.message; }
          if (out.meta) {
            try { const p = await gGet(cfg.metaToken, "/" + cfg.pageId, { fields: "id,name" }); out.page = { id: p.id, name: p.name }; out.fbPage.ok = true; } catch (e) { out.fbPage.error = e.message; }
            try {
              cfg.igId = ""; // 每次檢查都重新查一次連結的 IG 帳號
              const a = await igAccount(cfg); out.ig = a;
              const q = await gGet(cfg.metaToken, `/${a.id}/content_publishing_limit`, { fields: "config,quota_usage" });
              const d = (q.data || [])[0] || {};
              out.igPublish = { ok: true, error: "", used: d.quota_usage || 0, limit: (d.config && d.config.quota_total) || 0 };
            } catch (e) { out.igPublish.error = e.message; }
          }
          const js = await jobsRef().get();
          if (js.exists()) out.pending = Object.values(js.val()).filter((j) => j && j.status === "queued").length;
          return res.json(out);
        }
        case "mcpList": {
          const path = normPath(cfg, body.path || "");
          const l = await listFolder(cfg, path);
          return res.json({ path: relPath(cfg, path) || "(官網部門)", folders: l.folders, files: l.files.map((f) => ({ name: f.name, path: f.path, size: f.size, type: f.type || "other" })) });
        }
        case "mcpPreview": {
          const files = await resolveFiles(cfg, body);
          const job = buildJob(body, files);
          const v = validate(job.kind, files, job.targets);
          const out = [];
          for (const f of files) {
            const o = { name: f.name, path: f.path, type: f.type, size: f.size };
            try {
              if (body.deep !== false && now() - started < 35000) {
                const raw = await dbxDownload(cfg, f.full);
                if (f.type === "image") {
                  const meta = await getSharp()(raw, { failOn: "none" }).metadata();
                  const rot = meta.orientation && meta.orientation >= 5;
                  o.width = rot ? meta.height : meta.width; o.height = rot ? meta.width : meta.height; o.format = meta.format;
                  const r = o.width / o.height;
                  if (job.kind === "story" && Math.abs(r - 9 / 16) > 0.03) v.warn.push(`${f.name}：比例 ${o.width}×${o.height} 不是 9:16，限動上下可能會被補邊或裁切`);
                  if (job.kind === "post" && job.targets.ig && (r < 0.79 || r > 1.92)) v.warn.push(`${f.name}：比例 ${o.width}×${o.height} 超出 IG 貼文允許範圍（4:5 到 1.91:1），IG 可能拒絕`);
                } else {
                  o.seconds = Math.round(mp4Seconds(raw) * 10) / 10;
                  if (!o.seconds) v.warn.push(`${f.name}：讀不到影片長度，無法事先確認是否超過 ${STORY_MAX_SEC} 秒`);
                  else if (job.kind === "story" && o.seconds > STORY_MAX_SEC + 0.5) v.block.push(`${f.name}：影片 ${o.seconds} 秒，超過限動上限 ${STORY_MAX_SEC} 秒`);
                }
              }
            } catch (e) { v.warn.push(`${f.name}：讀取失敗（${String(e.message).slice(0, 120)}）`); }
            out.push(o);
          }
          let thumbs = {};
          if (body.thumbs !== false) {
            try {
              const tj = await dbxRpc(cfg, "/files/get_thumbnail_batch", { entries: files.slice(0, 25).map((f) => ({ path: f.full, format: "jpeg", size: "w640h480", mode: "bestfit" })) });
              (tj.entries || []).forEach((e, i) => { if (e[".tag"] === "success") thumbs[files[i].path] = e.thumbnail; });
            } catch (e) {}
          }
          return res.json({ kind: job.kind, targets: Object.keys(job.targets).filter((k) => job.targets[k]), files: out, warnings: v.warn, blockers: v.block, thumbs });
        }
        case "mcpPublish": {
          if (!cfg.metaToken || !cfg.pageId) return res.status(400).json({ error: "尚未設定 Meta" });
          const files = await resolveFiles(cfg, body);
          const job = buildJob(body, files);
          const v = validate(job.kind, files, job.targets);
          if (v.block.length) return res.status(400).json({ error: v.block.join("；") });
          if (job.kind === "post" && !job.caption.trim() && !files.length) return res.status(400).json({ error: "沒有內容" });
          const ref = await jobsRef().push(job);
          if (!job.scheduledAt) await runJobs(cfg, { onlyId: ref.key, deadline: started + 45000 });
          const snap = await ref.get();
          return res.json({ job: publicJob(cfg, ref.key, snap.val()) });
        }
        case "mcpJobs": {
          if (body.id) {
            const r0 = await jobsRef().child(String(body.id)).get();
            if (!r0.exists()) return res.status(404).json({ error: "找不到這份工作" });
            if (body.advance !== false && r0.val().status === "queued" && (r0.val().scheduledAt || 0) <= now()) await runJobs(cfg, { onlyId: String(body.id), deadline: started + 45000 });
            const r1 = await jobsRef().child(String(body.id)).get();
            return res.json({ job: publicJob(cfg, String(body.id), r1.val()) });
          }
          const snap = await jobsRef().get();
          const list = snap.exists() ? Object.entries(snap.val()).filter(([, j]) => j && j.createdAt).map(([id, j]) => publicJob(cfg, id, j)) : [];
          list.sort((a, b) => b.createdAt - a.createdAt);
          return res.json({ jobs: list.slice(0, Number(body.n) || 15) });
        }
        case "mcpCancel": {
          const ref = jobsRef().child(String(body.id || ""));
          const s = await ref.get();
          if (!s.exists()) return res.status(404).json({ error: "找不到這份工作" });
          const job = s.val();
          if (job.status !== "queued") return res.status(400).json({ error: "這份工作已經結束，無法取消" });
          if (job.running && now() - job.running < LOCK_MS) return res.status(409).json({ error: "正在發布中，請稍後再試" });
          let touched = false;
          jobTargets(job).forEach((x) => { if (x.state === "pending") x.state = "canceled"; else touched = true; });
          job.status = touched ? settle(Object.assign({}, job, { status: "" })) : "canceled";
          if (job.status === "queued") job.status = "partial";
          await ref.update({ items: job.items || null, post: job.post || null, status: job.status, finishedAt: now() });
          return res.json({ job: publicJob(cfg, String(body.id), job) });
        }
        case "mcpRetry": {
          const ref = jobsRef().child(String(body.id || ""));
          const s = await ref.get();
          if (!s.exists()) return res.status(404).json({ error: "找不到這份工作" });
          const job = s.val();
          if (!["partial", "failed"].includes(job.status)) return res.status(400).json({ error: "只有失敗或部分失敗的工作可以重試" });
          let n = 0;
          jobTargets(job).forEach((x) => { if (x.state === "error" || (body.includeUnknown === true && x.state === "unknown")) { x.state = "pending"; x.err = null; x.containerId = null; n++; } });
          if (!n) return res.status(400).json({ error: "沒有可以重試的項目（狀態不明的項目要先到粉專／IG 確認）" });
          await ref.update({ items: job.items || null, post: job.post || null, status: "queued", finishedAt: null });
          await runJobs(cfg, { onlyId: String(body.id), deadline: started + 45000 });
          const r1 = await ref.get();
          return res.json({ job: publicJob(cfg, String(body.id), r1.val()) });
        }
        default:
          return res.status(400).json({ error: "未知動作 " + action });
      }
    } catch (e) {
      console.error(action, e);
      return res.status(500).json({ error: String(e.message || e).slice(0, 500) });
    }
  }

  return { ACTIONS, handle, runJobs, serveMedia, newKey, _test: { normPath, relPath, toJpeg, mp4Seconds, checkKey, buildJob, settle, hashKey } };
}

module.exports = makeMcp;
