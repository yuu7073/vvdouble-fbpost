// 打包成單一檔案，再組出 bundle/（manifest.json + server/index.js），最後用 mcpb pack 產生安裝檔
import { build } from "esbuild";
import { mkdirSync, copyFileSync, rmSync, writeFileSync } from "node:fs";
rmSync("bundle", { recursive: true, force: true });
mkdirSync("bundle/server", { recursive: true });
await build({ entryPoints: ["src/index.js"], bundle: true, platform: "node", format: "cjs", target: "node18", outfile: "bundle/server/index.js", legalComments: "none", logLevel: "warning" });
copyFileSync("manifest.json", "bundle/manifest.json");
writeFileSync("bundle/package.json", JSON.stringify({ name: "vv-post", version: "1.0.0", private: true, type: "commonjs" }, null, 2));
console.log("bundle ready");
