import { chromium } from "/Users/christian/dev/projects/personal/unslop/node_modules/playwright/index.mjs";
import { writeFileSync, readFileSync } from "node:fs";
const [kind, out] = process.argv.slice(2);
const b = await chromium.launch();
const icons = [];
for (const [name, port] of [["dev", 4420], ["uat", 4430], ["production", 4440]]) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 640 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: "dark" });
  const p = await ctx.newPage();
  await p.goto(`http://127.0.0.1:${port}`); await p.locator("h1").first().waitFor(); await p.waitForTimeout(1200);
  await p.screenshot({ path: `${out}/${name}-${kind}.png` });
  const label = await p.locator('meta[name="apple-mobile-web-app-title"]').getAttribute("content");
  const icon = await (await ctx.request.get(`http://127.0.0.1:${port}/apple-touch-icon.png`)).body();
  icons.push({ label, icon: `data:image/png;base64,${icon.toString("base64")}` });
  await ctx.close();
}
const uri = f => `data:image/png;base64,${readFileSync(f).toString("base64")}`;
const p = await (await b.newContext({ viewport: { width: 720, height: 600 }, deviceScaleFactor: 2 })).newPage();
await p.setContent(`<style>body{margin:0;background:#8a8f99;font:13px -apple-system}#w{padding:16px;width:688px}.r{display:flex;gap:16px;justify-content:space-between}.i{text-align:center;color:#fff;width:216px}.i img.k{width:64px;border-radius:14px;margin-bottom:4px}.s{width:216px;border-radius:14px;margin-top:10px;display:block}h2{color:#fff;margin:0 0 12px}</style><div id=w><h2>${kind === "before" ? "Before" : "After"}</h2><div class=r>${["dev","uat","production"].map((n,i)=>`<div class=i><img class=k src="${icons[i].icon}"><div>${icons[i].label}</div><img class=s src="${uri(`${out}/${n}-${kind}.png`)}"></div>`).join("")}</div></div>`);
await p.locator("#w").screenshot({ path: `${out}/phone-${kind}.png` });
await b.close();
