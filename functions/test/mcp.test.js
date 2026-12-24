// 「VV 發文」後台模組測試：用假的資料庫、假的 Dropbox、假的 Meta，不會真的發任何東西。
// 執行：cd functions && node test/mcp.test.js
"use strict";
const sharp = require("sharp");
const makeMcp = require("../mcp");

let pass = 0, fail = 0;
const ok = (c, name) => { if (c) pass++; else { fail++; console.log("  FAIL:", name); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name + ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

const { world, mp4 } = require("./world");
const count = (calls, re) => calls.filter((c) => re.test(c)).length;
const FOLDER = "行銷部週末素材交接/2026/12月/1224/限動";

(async () => {
  // 1 路徑
  { const w = await world(); const n = w.mcp._test.normPath, c = w.cfg, d = w.DEPT.toLowerCase();
    eq(n(c, "行銷部週末素材交接/2026").toLowerCase(), d + "/行銷部週末素材交接/2026", "相對路徑");
    eq(n(c, w.DEPT + "/A/b.png").toLowerCase(), d + "/a/b.png", "完整路徑");
    eq(n(c, "ns:5084414193//行銷部週末素材交接/2026/12月/1224").toLowerCase(), d + "/行銷部週末素材交接/2026/12月/1224", "ns 路徑");
    eq(n(c, "/別的團隊資料夾/官網部門/x").toLowerCase(), d + "/x", "其他根目錄一律收進官網部門");
    eq(n(c, "/財務/薪資").toLowerCase(), d + "/財務/薪資", "官網部門以外的路徑會被收進官網部門底下");
    let threw = false; try { n(c, "行銷/../../財務") } catch (e) { threw = true; } ok(threw, "拒絕 ..");
    eq(n(c, "").toLowerCase(), d, "空路徑＝官網部門"); }

  // 2 金鑰
  { const w = await world();
    let r = await w.call({ action: "mcpStatus" }, "");
    eq(r.code, 401, "沒帶金鑰 401");
    for (let i = 0; i < 5; i++) r = await w.call({ action: "mcpStatus" }, "wrong" + i, "9.9.9.9");
    eq(r.code, 401, "第 5 次錯誤仍回 401 並上鎖");
    r = await w.call({ action: "mcpStatus" }, w.key, "9.9.9.9"); eq(r.code, 429, "上鎖後連正確金鑰也擋");
    r = await w.call({ action: "mcpStatus" }, w.key, "2.2.2.2"); eq(r.code, 200, "其他 IP 不受影響");
    w.clock.t += 16 * 60000; r = await w.call({ action: "mcpStatus" }, w.key, "9.9.9.9"); eq(r.code, 200, "15 分鐘後解鎖");
    ok(r.body.ig && r.body.ig.username === "vvdoubleofficial" && r.body.igPublish.ok && r.body.fbPage.ok, "status 內容");
    ok(!JSON.stringify(r.body).includes("PAGE_TOKEN") && !JSON.stringify(w.D._root).includes(w.key), "回應不含權杖、資料庫不存明碼金鑰");
    w.cfg.mcpKeyHash = ""; r = await w.call({ action: "mcpStatus" }, w.key, "3.3.3.3"); eq(r.code, 401, "停用金鑰後被拒");
    const before = w.calls.length; r = await w.call({ action: "mcpPublish", folder: FOLDER }, "nope", "4.4.4.4"); ok(r.code === 401 && w.calls.length === before, "未授權不會碰 Meta／Dropbox"); }

  // 3 圖片轉檔、影片長度
  { const w = await world(); const t = w.mcp._test;
    const a = await t.toJpeg(w.files[w.DEPT + "/行銷部週末素材交接/2026/12月/1224/限動/門市01.png"]);
    const am = await sharp(a.buf).metadata(); ok(am.format === "jpeg" && am.width === 1080 && am.height === 1920 && !am.hasAlpha && a.converted, "PNG 轉 JPEG、去透明");
    const b = await t.toJpeg(w.files[w.DEPT + "/行銷部週末素材交接/2026/12月/1224/限動/門市02.png"]);
    ok(b.width === 1440 && b.height === 2560, "過大圖片縮到 1440×2560");
    const j = w.files[w.DEPT + "/行銷部週末素材交接/2026/12月/1224/限動/1225預告.jpg"]; const c = await t.toJpeg(j); ok(c.buf === j && !c.converted, "合格 JPEG 原檔直送");
    eq(Math.round(t.mp4Seconds(mp4(21.5)) * 10), 215, "mp4 長度 v0"); eq(Math.round(t.mp4Seconds(mp4(75, 1))), 75, "mp4 長度 v1"); eq(t.mp4Seconds(Buffer.from("nothing")), 0, "讀不到回 0"); }

  // 4 列資料夾、預覽
  { const w = await world();
    let r = await w.call({ action: "mcpList", path: FOLDER });
    eq(r.body.files.map((f) => f.name), ["1225預告.jpg", "門市01.png", "門市02.png", "暢滯銷01.mp4", "說明.txt"], "列檔排序（數字在前，其餘照中文排序）");
    r = await w.call({ action: "mcpPreview", kind: "story", folder: FOLDER });
    eq(r.body.files.map((f) => f.type), ["image", "image", "image", "video"], "預覽只留圖片與影片");
    ok(r.body.blockers.length === 0 && r.body.files[3].seconds === 21.5 && r.body.files[1].width === 1080, "預覽讀到尺寸與秒數");
    ok(r.body.warnings.some((x) => x.includes("1225預告")), "非 9:16 有提醒");
    ok(Object.keys(r.body.thumbs).length === 4, "縮圖");
    ok(count(w.calls, /^(POST|GET) \//) === 0, "預覽完全不碰 Meta");
    r = await w.call({ action: "mcpPreview", kind: "story", files: ["long/太長.mp4"] }); ok(r.body.blockers.length === 1, "超過 60 秒列為不可發");
    r = await w.call({ action: "mcpPublish", kind: "story", files: ["long/不存在.mp4"] }); ok(r.code === 500 && /not_found/.test(r.body.error), "不存在的檔案回錯誤"); }

  // 5 限動完整流程
  { const w = await world();
    const order = ["門市01.png", "門市02.png", "暢滯銷01.mp4", "1225預告.jpg"].map((n) => FOLDER + "/" + n);
    let r = await w.call({ action: "mcpPublish", kind: "story", files: order, targets: ["fb", "ig"] });
    let guard = 0; while (r.body.job.status === "queued" && guard++ < 10) r = await w.call({ action: "mcpJobs", id: r.body.job.id });
    eq(r.body.job.status, "done", "限動全部完成");
    eq(r.body.job.items.map((i) => i.name), ["門市01.png", "門市02.png", "暢滯銷01.mp4", "1225預告.jpg"], "順序照指定");
    ok(r.body.job.items.every((i) => i.fb.state === "done" && i.ig.state === "done" && i.fb.id && i.ig.id), "每一則 FB、IG 都有結果代碼");
    eq(count(w.calls, /photo_stories/), 3, "FB 圖片限動 3 次"); eq(count(w.calls, /video_stories:finish/), 1, "FB 影片限動 1 次"); eq(count(w.calls, /media_publish/), 4, "IG 發布 4 次");
    eq(count(w.calls, /rupload|video-upload|ig-api-upload/), 2, "影片上傳 FB、IG 各一次");
    ok(w.meta.served.length === 3 && w.meta.served.every((s) => s.code === 200 && s.format === "jpeg" && s.type === "image/jpeg"), "IG 抓到的都是 JPEG");
    ok(w.meta.served[1].w === 1440, "IG 抓到的大圖已縮小");
    eq(count(w.calls, /dbx:download:暢滯銷01/), 1, "影片只下載一次");
    const pubIdx = w.calls.map((c, i) => (/photo_stories|video_stories:finish/.test(c) ? i : -1)).filter((i) => i >= 0); ok(pubIdx.every((v, i, a) => !i || v > a[i - 1]), "FB 依序發出");
    // 再推進一次不會重複發
    const n0 = count(w.calls, /photo_stories|video_stories:finish|media_publish/);
    await w.call({ action: "mcpJobs", id: r.body.job.id }); await w.mcp.runJobs(w.cfg, { deadline: w.clock.t + 200000 });
    eq(count(w.calls, /photo_stories|video_stories:finish|media_publish/), n0, "完成後再跑不會重複發"); }

  // 6 影片太長：該則失敗，其他照發
  { const w = await world();
    let r = await w.call({ action: "mcpPublish", kind: "story", files: [FOLDER + "/門市01.png", "long/太長.mp4"] });
    eq(r.code, 200, "未先預覽也能建立");
    let g = 0; while (r.body.job.status === "queued" && g++ < 10) r = await w.call({ action: "mcpJobs", id: r.body.job.id });
    eq(r.body.job.status, "partial", "部分完成");
    ok(/超過限動上限/.test(r.body.job.items[1].fb.error) && /超過限動上限/.test(r.body.job.items[1].ig.error) && r.body.job.items[0].ig.state === "done", "錯誤訊息清楚");
    eq(count(w.calls, /video_stories/), 0, "太長的影片不會送到 Meta"); }

  // 7 時間不夠：分多次完成，不重複
  { const w = await world();
    const ref = await w.D.ref("/fbpost/mcpJobs").push(w.mcp._test.buildJob({ kind: "story", targets: ["fb", "ig"] }, [1, 2].map((i) => ({ full: w.DEPT + "/" + FOLDER + "/門市0" + i + ".png", name: "門市0" + i + ".png", type: "image", size: 10 }))));
    await w.mcp.runJobs(w.cfg, { deadline: w.clock.t + 15000 });
    let j = (await ref.get()).val(); eq(j.status, "queued", "時間不夠時維持排隊"); ok(!j.running, "釋放鎖");
    eq(count(w.calls, /photo_stories|media_publish/), 0, "時間不夠不開始");
    await w.mcp.runJobs(w.cfg, { deadline: w.clock.t + 200000 });
    j = (await ref.get()).val(); eq(j.status, "done", "之後補完"); eq(count(w.calls, /photo_stories/), 2, "各發一次"); }

  // 8 IG 影片處理中跨次續跑
  { const w = await world({ igPolls: 30 });
    let r = await w.call({ action: "mcpPublish", kind: "story", files: [FOLDER + "/暢滯銷01.mp4"], targets: ["ig"] });
    eq(r.body.job.status, "queued", "IG 還在處理"); eq(r.body.job.items[0].ig.state, "processing", "狀態 processing");
    eq(count(w.calls, /media_publish/), 0, "處理完之前不發布");
    let g = 0; while (r.body.job.status === "queued" && g++ < 10) r = await w.call({ action: "mcpJobs", id: r.body.job.id });
    eq(r.body.job.status, "done", "處理完後發布"); eq(count(w.calls, /media_publish/), 1, "只發一次"); eq(count(w.calls, /POST \/ig1\/media:STORIES/), 1, "容器只建一次"); }

  // 9 中斷在 working：標成不明，不自動重發
  { const w = await world();
    const job = w.mcp._test.buildJob({ kind: "story", targets: ["fb", "ig"] }, [{ full: w.DEPT + "/" + FOLDER + "/門市01.png", name: "門市01.png", type: "image", size: 10 }]);
    job.items[0].fb.state = "working";
    const ref = await w.D.ref("/fbpost/mcpJobs").push(job);
    await w.mcp.runJobs(w.cfg, { deadline: w.clock.t + 200000 });
    const j = (await ref.get()).val(); eq(j.items[0].fb.state, "unknown", "working 變 unknown"); eq(j.items[0].ig.state, "done", "另一平台照常"); eq(j.status, "partial", "整體 partial");
    eq(count(w.calls, /photo_stories/), 0, "不明狀態不重發");
    let r = await w.call({ action: "mcpRetry", id: ref.key }); eq(r.code, 400, "不明狀態預設不能重試");
    r = await w.call({ action: "mcpRetry", id: ref.key, includeUnknown: true }); eq(r.body.job.status, "done", "明確要求才重發"); }

  // 10 Meta 回錯：記錯誤、可重試、只補失敗的那一個
  { let on = true; const w = await world({ failOn: (tag) => on && /photo_stories/.test(tag) });
    let r = await w.call({ action: "mcpPublish", kind: "story", files: [FOLDER + "/門市01.png"] });
    eq(r.body.job.status, "partial", "FB 失敗、IG 成功"); ok(/模擬失敗.*代碼 100\/33/.test(r.body.job.items[0].fb.error), "帶出 Meta 錯誤代碼");
    on = false; r = await w.call({ action: "mcpRetry", id: r.body.job.id });
    eq(r.body.job.status, "done", "重試成功"); eq(count(w.calls, /media_publish/), 1, "IG 沒有被重發"); }

  // 11 排程
  { const w = await world();
    const at = w.clock.t + 3 * 3600000;
    let r = await w.call({ action: "mcpPublish", kind: "story", files: [FOLDER + "/門市01.png"], scheduledAt: at });
    eq(r.body.job.status, "queued", "排程先排隊"); eq(r.body.job.scheduledAt, at, "記下時間"); eq(count(w.calls, /POST \//), 0, "還沒到時間不發");
    await w.mcp.runJobs(w.cfg, { deadline: w.clock.t + 200000 }); eq(count(w.calls, /POST \//), 0, "排程器也不會提早發");
    r = await w.call({ action: "mcpJobs", id: r.body.job.id }); eq(count(w.calls, /POST \//), 0, "查詢也不會提早發");
    w.clock.t = at + 1000; await w.mcp.runJobs(w.cfg, { deadline: w.clock.t + 200000 });
    r = await w.call({ action: "mcpJobs", id: r.body.job.id }); eq(r.body.job.status, "done", "到時間由排程器發出");
    // 取消
    let c = await w.call({ action: "mcpPublish", kind: "story", files: [FOLDER + "/門市01.png"], scheduledAt: w.clock.t + 3600000 });
    c = await w.call({ action: "mcpCancel", id: c.body.job.id }); eq(c.body.job.status, "canceled", "取消排程");
    const n0 = count(w.calls, /photo_stories/); w.clock.t += 2 * 3600000; await w.mcp.runJobs(w.cfg, { deadline: w.clock.t + 200000 }); eq(count(w.calls, /photo_stories/), n0, "取消後不會發");
    const l = await w.call({ action: "mcpJobs" }); ok(l.body.jobs.length === 2, "工作清單"); }

  // 12 貼文：單圖、輪播、限制
  { const w = await world(); const K = "行銷部週末素材交接/2026/12月/1224/知識型貼文";
    let r = await w.call({ action: "mcpPublish", kind: "post", files: [K + "/vvpost_vol19_01.jpg"], caption: "單圖 #VVDOUBLE" });
    eq(r.body.job.status, "done", "單圖貼文完成"); ok(w.meta.feed.message === "單圖 #VVDOUBLE" && JSON.parse(w.meta.feed.attached_media).length === 1 && w.meta.feed.published === "true", "FB 貼文內容");
    ok(r.body.job.post.ig.url.includes("instagram.com"), "IG 回傳連結"); eq(count(w.calls, /POST \/ig1\/media$/), 1, "IG 單圖容器");
    r = await w.call({ action: "mcpPublish", kind: "post", folder: K, caption: "輪播" });
    eq(r.body.job.status, "done", "輪播完成"); eq(count(w.calls, /:child/), 3, "3 個子容器"); eq(count(w.calls, /:CAROUSEL/), 1, "1 個輪播容器"); eq(JSON.parse(w.meta.feed.attached_media).length, 3, "FB 3 張");
    r = await w.call({ action: "mcpPublish", kind: "post", files: [FOLDER + "/暢滯銷01.mp4"], caption: "x" }); ok(r.code === 400 && /只支援圖片/.test(r.body.error), "貼文擋影片");
    const many = {}; for (let i = 0; i < 11; i++) many[w.DEPT + "/many/" + String(i).padStart(2, "0") + ".jpg"] = w.files[w.DEPT + "/" + K + "/vvpost_vol19_01.jpg"];
    const w2 = await world({ files: many }); r = await w2.call({ action: "mcpPublish", kind: "post", folder: "many", caption: "x" }); ok(r.code === 400 && /最多 10 張/.test(r.body.error), "IG 輪播超過 10 張擋下");
    r = await w2.call({ action: "mcpPublish", kind: "post", folder: "many", caption: "x", targets: ["fb"] }); eq(r.body.job.status, "done", "只發 FB 不受 10 張限制"); }

  // 13 同時執行：只有一個會動手
  { const w = await world();
    const ref = await w.D.ref("/fbpost/mcpJobs").push(w.mcp._test.buildJob({ kind: "story", targets: ["fb"] }, [{ full: w.DEPT + "/" + FOLDER + "/門市01.png", name: "門市01.png", type: "image", size: 10 }]));
    await Promise.all([w.mcp.runJobs(w.cfg, { deadline: w.clock.t + 200000 }), w.mcp.runJobs(w.cfg, { deadline: w.clock.t + 200000 }), w.mcp.runJobs(w.cfg, { onlyId: ref.key, deadline: w.clock.t + 200000 })]);
    eq(count(w.calls, /photo_stories/), 1, "同時三個執行者只發一次"); }

  // 14 一次性圖片代碼
  { const w = await world();
    const mk = (m) => { const res = { code: 0, body: null, status(c) { this.code = c; return this; }, set() {}, send(b) { this.body = b; return this; } }; return w.mcp.serveMedia(w.cfg, { query: { m } }, res).then(() => res); };
    eq((await mk("abc")).code, 404, "亂填代碼 404"); eq((await mk("a".repeat(48))).code, 404, "不存在的代碼 404");
    await w.D.ref("/fbpost/mcpMedia/" + "b".repeat(48)).set({ path: w.DEPT + "/" + FOLDER + "/門市01.png", exp: w.clock.t - 1 }); eq((await mk("b".repeat(48))).code, 404, "過期代碼 404");
    await w.D.ref("/fbpost/mcpMedia/" + "c".repeat(48)).set({ path: w.DEPT + "/" + FOLDER + "/門市01.png", exp: w.clock.t + 1000 }); eq((await mk("c".repeat(48))).code, 200, "有效代碼 200");
    await w.mcp.runJobs(w.cfg, {}); const left = (await w.D.ref("/fbpost/mcpMedia").get()).val() || {}; ok(!left["b".repeat(48)] && left["c".repeat(48)], "過期代碼會被清掉"); }

  console.log(`\n${pass} 項通過，${fail} 項失敗`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
