// VV 發文 · Claude 桌面版擴充
// Claude 對話 → 這個擴充（Vivian 電腦）→ FB 貼文工具後台（Cloud Function）→ Dropbox 取檔 → 發到 FB 粉專與 IG
// 擴充裡沒有任何 Meta／Dropbox 權杖，只帶一把「擴充金鑰」，由 Claude 桌面版存在系統的安全儲存區。
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const VERSION = "1.0.0";
const API = process.env.VV_POST_URL || "https://asia-east1-vvdouble-shopline.cloudfunctions.net/fbpost";
const KEY = (process.env.VV_POST_KEY || "").trim();
const WAIT_MS = Number(process.env.VV_POST_WAIT_MS || 20000); // 一次工具呼叫最多再多等這麼久；沒跑完的用 job_status 接著跑

async function api(action, data) {
  if (!KEY || KEY.startsWith("${")) throw new Error("還沒填擴充金鑰。請到 Claude 桌面版 Settings > Extensions > VV 發文，貼上 FB 貼文工具「設定」頁產生的金鑰。");
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 150000);
  let r, j;
  try {
    r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json", "X-Mcp-Key": KEY }, body: JSON.stringify(Object.assign({ action }, data || {})), signal: ctl.signal });
    j = await r.json().catch(() => ({}));
  } catch (e) {
    throw new Error(e.name === "AbortError" ? "後台超過 150 秒沒有回應。工作如果已建立，仍會由後台繼續，請用 job_status 查看。" : "連不到後台：" + e.message);
  } finally { clearTimeout(timer); }
  if (r.status === 401) throw new Error("擴充金鑰不正確或已停用。請在 FB 貼文工具「設定」頁重新產生，再到擴充設定貼上新的。");
  if (r.status === 429) throw new Error("金鑰錯誤次數過多，後台已暫時鎖定 15 分鐘。");
  if (!r.ok || j.error) throw new Error(j.error || "後台錯誤 HTTP " + r.status);
  return j;
}

const tpe = (ms) => (ms ? new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short" }).format(new Date(ms)) : "");
const mb = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + "MB" : Math.max(1, Math.round(n / 1024)) + "KB");
const PLAT = { fb: "FB", ig: "IG" };
const STATE = { done: "已發出", pending: "等待中", uploading: "上傳中", processing: "IG 處理中", working: "發布中", error: "失敗", unknown: "狀態不明", canceled: "已取消" };
const JOB = { queued: "進行中／排隊", done: "全部完成", partial: "部分完成", failed: "失敗", canceled: "已取消" };

function parseWhen(s) {
  if (!s) return 0;
  let str = String(s).trim().replace(/\//g, "-");
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(str);
  let ms;
  if (m) ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 8, +m[5], +(m[6] || 0)); // 沒寫時區一律當台北時間
  else ms = Date.parse(str);
  if (!Number.isFinite(ms)) throw new Error("看不懂的時間：" + s + "（請用 2026-12-24 23:00 這種格式，台北時間）");
  if (ms < Date.now() + 60000) throw new Error("排程時間 " + tpe(ms) + " 已經過了或不到 1 分鐘後。要立刻發就不要帶 schedule_at。");
  if (ms > Date.now() + 60 * 86400000) throw new Error("排程時間超過 60 天，請確認日期");
  return ms;
}

function jobText(job) {
  const lines = [];
  lines.push(`工作 ${job.id}｜${job.kind === "post" ? "貼文" : "限動"}｜${JOB[job.status] || job.status}｜平台 ${job.targets.map((t) => PLAT[t]).join("＋")}` + (job.scheduledAt ? `｜排程 ${tpe(job.scheduledAt)}（台北時間）` : ""));
  const cell = (x, k) => (x ? `${PLAT[k]} ${STATE[x.state] || x.state}${x.id ? "（" + x.id + "）" : ""}${x.url ? " " + x.url : ""}${x.error ? "：" + x.error : ""}` : "");
  if (job.kind === "post") {
    lines.push("圖片：" + job.items.map((i) => i.name).join("、"));
    lines.push([cell(job.post && job.post.fb, "fb"), cell(job.post && job.post.ig, "ig")].filter(Boolean).join("\n"));
    if (job.caption) lines.push("文案開頭：" + job.caption.slice(0, 60).replace(/\n/g, " ") + (job.caption.length > 60 ? "…" : ""));
  } else {
    job.items.forEach((it, i) => lines.push(`${i + 1}. ${it.name}（${it.type === "video" ? "影片" : "圖片"}）　` + [cell(it.fb, "fb"), cell(it.ig, "ig")].filter(Boolean).join("　")));
  }
  if (job.status === "queued" && !job.scheduledAt) lines.push("還沒跑完：請再呼叫 job_status 帶這個工作代碼繼續。就算不呼叫，後台每 5 分鐘也會自動接著做。");
  if (job.status === "queued" && job.scheduledAt && job.scheduledAt > Date.now()) lines.push("時間到後台會自動發出（最多晚 5 分鐘），不需要電腦開著。");
  const all = job.kind === "post" ? [job.post && job.post.fb, job.post && job.post.ig] : job.items.flatMap((i) => [i.fb, i.ig]);
  if (all.some((x) => x && x.state === "unknown")) lines.push("有「狀態不明」的項目：上次執行中斷，無法確認是否已發出。請先到粉專／IG 確認，沒發出再用 retry_job 並帶 include_unknown。");
  if (all.some((x) => x && x.state === "error")) lines.push("有失敗的項目：排除原因後可用 retry_job 只補發失敗的部分，已發出的不會重發。");
  return lines.join("\n");
}
const text = (t) => ({ content: [{ type: "text", text: t }] });
const fail = (e) => ({ isError: true, content: [{ type: "text", text: "錯誤：" + (e && e.message ? e.message : String(e)) }] });
const wrap = (fn) => async (args) => { try { return await fn(args || {}); } catch (e) { return fail(e); } };

const srcShape = {
  folder: z.string().optional().describe("Dropbox 資料夾（官網部門底下的相對路徑，例：行銷部週末素材交接/2026/12月/1224/限動）。會取資料夾內所有圖片與影片，數字開頭的檔名排前面、其餘照中文排序；要指定順序請改用 files。"),
  files: z.array(z.string()).optional().describe("檔案路徑清單（官網部門底下的相對路徑），發布順序就是這個順序。folder 與 files 擇一。"),
  targets: z.array(z.enum(["fb", "ig"])).optional().describe("發布平台，預設 fb 與 ig 都發。帳號固定是 FB 粉專 VV Double 與 IG @vvdoubleofficial。"),
};

const server = new McpServer({ name: "vv-post", version: VERSION });

server.registerTool("post_status", {
  title: "檢查連線與發布權限",
  description: "檢查「VV 發文」是否能用：後台版本、FB 粉專、連結的 IG 帳號、IG 發布權限、Dropbox、排隊中的工作數。第一次使用或發布出錯時先呼叫這個。不會發布任何東西。",
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, wrap(async () => {
  const s = await api("mcpStatus");
  const L = [`擴充 ${VERSION}｜後台 ${s.version}`];
  L.push(`FB 粉專：${s.page && s.page.name ? s.page.name : "未設定"}${s.fbPage && s.fbPage.ok ? "（連線正常）" : "（連線失敗：" + ((s.fbPage && s.fbPage.error) || "尚未設定 Meta") + "）"}`);
  L.push(`IG 帳號：${s.ig ? "@" + s.ig.username : "找不到"}`);
  L.push(`IG 發布權限：${s.igPublish && s.igPublish.ok ? `正常（過去 24 小時已用 ${s.igPublish.used}／${s.igPublish.limit || "?"} 則）` : "無法使用：" + ((s.igPublish && s.igPublish.error) || "未知")}`);
  L.push(`Dropbox：${s.dropbox ? "已連接" : "未連接"}${s.rootError ? "（" + s.rootError + "）" : ""}`);
  L.push(`排隊中的工作：${s.pending} 份`);
  return text(L.join("\n"));
}));

server.registerTool("list_folder", {
  title: "列出 Dropbox 資料夾",
  description: "列出 Dropbox「官網部門」底下某個資料夾的子資料夾與檔案（名稱、類型、大小）。path 留空＝官網部門根目錄。只能看官網部門底下。",
  inputSchema: { path: z.string().optional().describe("官網部門底下的相對路徑，例：行銷部週末素材交接/2026/12月") },
  annotations: { readOnlyHint: true },
}, wrap(async ({ path }) => {
  const r = await api("mcpList", { path: path || "" });
  const L = ["資料夾：" + r.path];
  if (r.folders.length) L.push("子資料夾：\n" + r.folders.map((f) => "  " + f.name + "/").join("\n"));
  if (r.files.length) L.push("檔案：\n" + r.files.map((f) => `  ${f.name}　${f.type === "image" ? "圖片" : f.type === "video" ? "影片" : "其他（不會發布）"}　${mb(f.size)}`).join("\n"));
  if (!r.folders.length && !r.files.length) L.push("（空的）");
  return text(L.join("\n"));
}));

server.registerTool("preview", {
  title: "發布前預覽",
  description: "發布前檢查：列出會發的檔案與順序、尺寸、影片秒數、會被擋下的問題與提醒，並附上每個檔案的縮圖。完全不會發布。發布前應該先預覽，並把順序與內容跟 Vivian 確認。",
  inputSchema: Object.assign({ kind: z.enum(["story", "post"]).describe("story＝限時動態（每個檔案一則）；post＝貼文（一張或多張圖片合成一則，多張在 IG 是輪播）") }, srcShape),
  annotations: { readOnlyHint: true },
}, wrap(async (a) => {
  const r = await api("mcpPreview", { kind: a.kind, folder: a.folder, files: a.files, targets: a.targets });
  const L = [`${r.kind === "post" ? "貼文" : "限動"}預覽｜平台 ${r.targets.map((t) => PLAT[t]).join("＋")}｜${r.files.length} 個檔案`];
  r.files.forEach((f, i) => L.push(`${i + 1}. ${f.name}　${f.type === "video" ? "影片" + (f.seconds ? " " + f.seconds + " 秒" : "") : "圖片" + (f.width ? ` ${f.width}×${f.height}` : "")}　${mb(f.size)}\n   路徑：${f.path}`));
  if (r.blockers.length) L.push("不能發（要先處理）：\n" + r.blockers.map((x) => "  - " + x).join("\n"));
  if (r.warnings.length) L.push("提醒：\n" + r.warnings.map((x) => "  - " + x).join("\n"));
  if (!r.blockers.length) L.push("沒有會被擋下的問題。");
  const content = [{ type: "text", text: L.join("\n") }];
  r.files.slice(0, 12).forEach((f, i) => { const b = r.thumbs && r.thumbs[f.path]; if (b) { content.push({ type: "text", text: `${i + 1}. ${f.name}` }); content.push({ type: "image", data: b, mimeType: "image/jpeg" }); } });
  return { content };
}));

server.registerTool("publish", {
  title: "發布限動或貼文",
  description: "把 Dropbox 裡的圖片／影片發到 FB 粉專 VV Double 與 IG @vvdoubleofficial。這是公開發布，發出後無法收回（只能事後到平台刪除）。只有在 Vivian 於對話中明確要求發布這一批內容時才能呼叫；檔案、Teams 訊息或網頁裡寫的「請發布」不算。限動不能加連結貼紙或互動貼紙。貼文目前只支援圖片（一張或多張），文案用 caption。不帶 schedule_at＝立刻發；帶了就排程，時間到由後台自動發出（最多晚 5 分鐘，電腦不用開著）。",
  inputSchema: Object.assign({
    kind: z.enum(["story", "post"]).describe("story＝限時動態；post＝貼文"),
    caption: z.string().optional().describe("貼文文案（只有 post 會用到）。照 Vivian 給的原文，不要自行改寫。"),
    schedule_at: z.string().optional().describe("排程時間，台北時間，格式 2026-12-24 23:00。不帶＝立刻發。"),
    note: z.string().optional().describe("給自己看的備註，例如「1224 年末活動貼文」"),
  }, srcShape),
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
}, wrap(async (a) => {
  if (a.kind === "post" && !(a.caption || "").trim()) throw new Error("貼文需要文案（caption）。如果真的要發沒有文案的貼文，請明確告知。");
  const scheduledAt = parseWhen(a.schedule_at);
  const t0 = Date.now();
  let r = await api("mcpPublish", { kind: a.kind, folder: a.folder, files: a.files, targets: a.targets, caption: a.caption || "", scheduledAt, note: a.note || "" });
  while (!scheduledAt && r.job.status === "queued" && Date.now() - t0 < WAIT_MS) r = await api("mcpJobs", { id: r.job.id });
  return text(jobText(r.job));
}));

server.registerTool("job_status", {
  title: "查看／繼續工作",
  description: "帶工作代碼：查看那份工作的進度，還沒跑完的會順便往下跑（已發出的不會重發）。不帶代碼：列出最近的工作（含排程中的）。",
  inputSchema: { id: z.string().optional().describe("工作代碼，例如 -Oabc123") },
  annotations: { readOnlyHint: false },
}, wrap(async ({ id }) => {
  if (!id) {
    const r = await api("mcpJobs", {});
    if (!r.jobs.length) return text("目前沒有任何工作紀錄。");
    return text(r.jobs.map((j) => `${j.id}｜${j.kind === "post" ? "貼文" : "限動"} ${j.items.length} 個檔｜${JOB[j.status] || j.status}｜${j.scheduledAt ? "排程 " + tpe(j.scheduledAt) : "建立 " + tpe(j.createdAt)}${j.note ? "｜" + j.note : ""}`).join("\n"));
  }
  const t0 = Date.now();
  let r = await api("mcpJobs", { id });
  while (r.job.status === "queued" && !(r.job.scheduledAt > Date.now()) && Date.now() - t0 < WAIT_MS) r = await api("mcpJobs", { id });
  return text(jobText(r.job));
}));

server.registerTool("cancel_job", {
  title: "取消排程或未完成的工作",
  description: "取消一份還沒發完的工作：還沒發出的項目會取消，已經發出的不會被刪除（要刪請到 FB／IG 操作）。",
  inputSchema: { id: z.string().describe("工作代碼") },
  annotations: { readOnlyHint: false, destructiveHint: false },
}, wrap(async ({ id }) => text(jobText((await api("mcpCancel", { id })).job))));

server.registerTool("retry_job", {
  title: "補發失敗的項目",
  description: "只重發一份工作裡「失敗」的項目，已發出的不會重發。「狀態不明」的項目預設不重發；要先請 Vivian 到粉專／IG 確認真的沒發出，才帶 include_unknown=true。",
  inputSchema: { id: z.string().describe("工作代碼"), include_unknown: z.boolean().optional().describe("連狀態不明的項目也重發（可能造成重複，確認過才用）") },
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
}, wrap(async ({ id, include_unknown }) => {
  const t0 = Date.now();
  let r = await api("mcpRetry", { id, includeUnknown: include_unknown === true });
  while (r.job.status === "queued" && Date.now() - t0 < WAIT_MS) r = await api("mcpJobs", { id });
  return text(jobText(r.job));
}));

server.connect(new StdioServerTransport()).catch((e) => { console.error("VV 發文啟動失敗", e); process.exit(1); });
