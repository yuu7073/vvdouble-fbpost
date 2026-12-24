// 端對端測試：MCP 用戶端 → 打包好的擴充（node 子程序）→ HTTP → 後台模組（假 Dropbox／假 Meta）
// 執行：node test/e2e.mjs <解開的擴充資料夾>
import http from "node:http";
import { createRequire } from "node:module";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const require = createRequire(import.meta.url);
const { world } = require("../../functions/test/world.js");
const dir = process.argv[2];
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) pass++; else { fail++; console.log("  FAIL:", n); } };
const txt = (r) => r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
const count = (calls, re) => calls.filter((c) => re.test(c)).length;

async function serve(w) {
  const srv = http.createServer((req, res) => {
    let raw = ""; req.on("data", (d) => (raw += d)); req.on("end", async () => {
      const out = { code: 200, status(c) { this.code = c; return this; }, json(o) { res.writeHead(this.code, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); return this; } };
      try { await w.mcp.handle(w.cfg, { body: JSON.parse(raw || "{}"), headers: { "x-forwarded-for": "5.5.5.5" }, get: (h) => req.headers[h.toLowerCase()] || "" }, out, "test-backend"); }
      catch (e) { res.writeHead(500); res.end(JSON.stringify({ error: String(e.message) })); }
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${srv.address().port}/fbpost`, close: () => srv.close() };
}
async function connect(url, key, extra) {
  const client = new Client({ name: "e2e", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [dir + "/server/index.js"], env: Object.assign({ PATH: process.env.PATH, VV_POST_URL: url, VV_POST_KEY: key }, extra || {}) }));
  return client;
}
const FOLDER = "行銷部週末素材交接/2026/12月/1224/限動";

const w = await world(); const s = await serve(w);
let c = await connect(s.url, w.key);
const tools = (await c.listTools()).tools;
ok(tools.length === 7 && tools.every((t) => t.description && t.inputSchema), "7 個工具都有說明");
ok(tools.find((t) => t.name === "publish").annotations.destructiveHint === true, "publish 標示為會對外發布");

let r = await c.callTool({ name: "post_status", arguments: {} });
ok(/@vvdoubleofficial/.test(txt(r)) && /IG 發布權限：正常/.test(txt(r)) && /後台 test-backend/.test(txt(r)), "post_status");
r = await c.callTool({ name: "list_folder", arguments: { path: FOLDER } });
ok(/門市01\.png　圖片/.test(txt(r)) && /暢滯銷01\.mp4　影片/.test(txt(r)) && /說明\.txt　其他/.test(txt(r)), "list_folder");
r = await c.callTool({ name: "preview", arguments: { kind: "story", folder: FOLDER } });
ok(/限動預覽｜平台 FB＋IG｜4 個檔案/.test(txt(r)) && /21\.5 秒/.test(txt(r)) && r.content.filter((x) => x.type === "image").length === 4, "preview 有文字與 4 張縮圖");
ok(count(w.calls, /^POST \//) === 0, "到這裡為止完全沒有對 Meta 寫入");

const order = ["門市01.png", "門市02.png", "暢滯銷01.mp4", "1225預告.jpg"].map((n) => FOLDER + "/" + n);
r = await c.callTool({ name: "publish", arguments: { kind: "story", files: order } });
ok(!r.isError && /全部完成/.test(txt(r)) && (txt(r).match(/FB 已發出/g) || []).length === 4 && (txt(r).match(/IG 已發出/g) || []).length === 4, "publish 限動 4 則兩平台");
ok(txt(r).indexOf("1. 門市01.png") < txt(r).indexOf("3. 暢滯銷01.mp4") && txt(r).indexOf("3. 暢滯銷01.mp4") < txt(r).indexOf("4. 1225預告.jpg"), "回報順序＝指定順序");
ok(count(w.calls, /photo_stories/) === 3 && count(w.calls, /media_publish/) === 4, "後台實際發出的次數正確");

r = await c.callTool({ name: "publish", arguments: { kind: "story", files: [order[0]], schedule_at: "2020-01-01 10:00" } });
ok(r.isError && /已經過了/.test(txt(r)), "過去的時間擋下");
r = await c.callTool({ name: "publish", arguments: { kind: "story", files: [order[0]], schedule_at: "abc" } });
ok(r.isError && /看不懂的時間/.test(txt(r)), "亂填時間擋下");
const n0 = count(w.calls, /^POST \//);
const future = new Date(Date.now() + 26 * 3600000 + 8 * 3600000).toISOString().slice(0, 16).replace("T", " ");
w.clock.t = Date.now();
r = await c.callTool({ name: "publish", arguments: { kind: "story", files: [order[0]], schedule_at: future, note: "排程測試" } });
ok(!r.isError && /排程/.test(txt(r)) && /時間到後台會自動發出/.test(txt(r)) && count(w.calls, /^POST \//) === n0, "排程不會立刻發");
const jobId = /工作 (\S+?)｜/.exec(txt(r))[1];
r = await c.callTool({ name: "job_status", arguments: {} });
ok(txt(r).includes(jobId) && /排程測試/.test(txt(r)), "job_status 清單");
r = await c.callTool({ name: "job_status", arguments: { id: jobId } });
ok(count(w.calls, /^POST \//) === n0, "查詢排程中的工作不會提早發");
r = await c.callTool({ name: "cancel_job", arguments: { id: jobId } });
ok(/已取消/.test(txt(r)), "cancel_job");
r = await c.callTool({ name: "publish", arguments: { kind: "post", files: ["行銷部週末素材交接/2026/12月/1224/知識型貼文/vvpost_vol19_01.jpg"] } });
ok(r.isError && /需要文案/.test(txt(r)), "貼文沒文案擋下");
r = await c.callTool({ name: "publish", arguments: { kind: "post", folder: "行銷部週末素材交接/2026/12月/1224/知識型貼文", caption: "測試文案\n#VVDOUBLE" } });
ok(!r.isError && /貼文｜全部完成/.test(txt(r)) && /instagram\.com/.test(txt(r)) && w.meta.feed.message === "測試文案\n#VVDOUBLE", "publish 貼文（輪播）文案原樣送出");
r = await c.callTool({ name: "retry_job", arguments: { id: jobId } });
ok(r.isError, "不能重試已取消的工作");
await c.close();

// 金鑰錯誤／沒填
c = await connect(s.url, "vvp_wrong");
r = await c.callTool({ name: "post_status", arguments: {} }); ok(r.isError && /金鑰不正確或已停用/.test(txt(r)), "錯誤金鑰的訊息");
await c.close();
c = await connect(s.url, "${user_config.post_key}");
r = await c.callTool({ name: "post_status", arguments: {} }); ok(r.isError && /還沒填擴充金鑰/.test(txt(r)), "沒填金鑰的訊息");
await c.close(); s.close();

// IG 處理較久：一次呼叫內自動接著跑完
const w2 = await world({ igPolls: 30 }); const s2 = await serve(w2);
c = await connect(s2.url, w2.key);
r = await c.callTool({ name: "publish", arguments: { kind: "story", files: [FOLDER + "/暢滯銷01.mp4"], targets: ["ig"] } });
ok(/全部完成/.test(txt(r)) && count(w2.calls, /media_publish/) === 1, "處理較久也會跑完且只發一次");
await c.close(); s2.close();
// 等不到就回報「還沒跑完」
const w3 = await world({ igPolls: 30 }); const s3 = await serve(w3);
c = await connect(s3.url, w3.key, { VV_POST_WAIT_MS: "0" });
r = await c.callTool({ name: "publish", arguments: { kind: "story", files: [FOLDER + "/暢滯銷01.mp4"], targets: ["ig"] } });
ok(/IG 處理中/.test(txt(r)) && /請再呼叫 job_status/.test(txt(r)), "沒跑完時會明講並指示下一步");
const id3 = /工作 (\S+?)｜/.exec(txt(r))[1];
for (let i = 0; i < 8 && !/全部完成/.test(txt(r)); i++) r = await c.callTool({ name: "job_status", arguments: { id: id3 } });
ok(/全部完成/.test(txt(r)) && count(w3.calls, /media_publish/) === 1, "job_status 接著跑完");
await c.close(); s3.close();

console.log(`\n${pass} 項通過，${fail} 項失敗`);
process.exit(fail ? 1 : 0);
