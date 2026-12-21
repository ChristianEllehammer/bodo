import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdirSync, renameSync } from "node:fs";
const out = process.argv[2];
const b = await chromium.launch();
const B = 4460, P7 = 4464, P8 = 4468;
const url = p => `http://127.0.0.1:${p}`;
const wait = (p, ms) => p.waitForTimeout(ms);
const desk = { viewport: { width: 720, height: 700 }, deviceScaleFactor: 2 };
const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const open = async (port, opts) => { const p = await (await b.newContext(opts)).newPage(); await p.goto(url(port)); await p.locator("h1").first().waitFor(); await wait(p, 1000); return p; };
const uri = f => `data:image/png;base64,${readFileSync(f).toString("base64")}`;
const css = `*{box-sizing:border-box}body{margin:0;background:#e9e9ec;font:15px -apple-system,system-ui,sans-serif;color:#111}h1{font-size:22px;margin:0 0 16px}.r{display:flex;gap:20px;align-items:flex-start}.c{flex:none}.t{display:inline-block;font-weight:600;padding:5px 12px;border-radius:7px;color:#fff;margin-bottom:10px}.b{background:#b42318}.a{background:#067647}img,iframe{display:block;border:1px solid #c9c9ce;border-radius:10px;background:#fff}#w{padding:24px;display:inline-block}`;
async function combine(name, title, w) {
  const p = await (await b.newContext({ viewport: { width: w * 2 + 90, height: 800 }, deviceScaleFactor: 2 })).newPage();
  await p.setContent(`<style>${css}</style><div id=w><h1>${title}</h1><div class=r>${["before", "after"].map(k => `<div class=c><div class="t ${k[0]}">${k === "before" ? "Before" : "After"}</div><img style="width:${w}px" src="${uri(`${out}/${name}-${k}.png`)}"></div>`).join("")}</div></div>`);
  await wait(p, 200); await p.locator("#w").screenshot({ path: `${out}/${name}-before-after.png` }); await p.context().close();
}
async function still(name, title, after, opts, w, act, shot) {
  const res = {};
  await Promise.all([["before", B], ["after", after]].map(async ([k, port]) => {
    const p = await open(port, opts); res[k] = await act(p);
    const o = shot ? await shot(p) : {}; await p.screenshot({ path: `${out}/${name}-${k}.png`, ...o }); await p.context().close();
  }));
  await combine(name, title, w); console.log(name, JSON.stringify(res));
}
// One recording with both versions side by side, driven by the same steps
async function video(name, title, after, steps, kinds = ["both", "before", "after"]) {
  await Promise.all(kinds.map(async kind => {
    const cols = kind === "both" ? ["before", "after"] : [kind];
    const W = 660, H = 620, size = { width: cols.length * (W + 20) + 28, height: H + 150 };
    const dir = `${out}/raw-${name}-${kind}`; mkdirSync(dir, { recursive: true });
    const ctx = await b.newContext({ viewport: size, recordVideo: { dir, size } });
    const t0 = Date.now(); const p = await ctx.newPage();
    // A page on the same machine, so the frames load like the real thing
    await p.setContent(`<style>${css}#w{padding:20px}#s{height:24px;margin:-6px 0 12px;font-size:16px;color:#333}</style><div id=w><h1>${title}</h1><div id=s>The board as it opens</div><div class=r>${cols.map(k => `<div class=c><div class="t ${k[0]}">${k === "before" ? "Before" : "After"}</div><iframe id=${k} width=${W} height=${H} src="${url(k === "before" ? B : after)}"></iframe></div>`).join("")}</div></div>`);
    const fr = cols.map(k => p.frameLocator(`#${k}`));
    for (const f of fr) await f.locator("h1").first().waitFor(); await wait(p, 900);
    const skip = (Date.now() - t0) / 1000 - 0.6;
    for (const [cap, act] of steps) { await p.locator("#s").evaluate((e, c) => { e.textContent = c; }, cap); await wait(p, 700); for (const f of fr) await act(f, p); await wait(p, 1900); }
    const v = p.video(); await ctx.close(); const src = await v.path(); const base = `${out}/${name}-${kind === "both" ? "before-after" : kind}`;
    execFileSync("ffmpeg", ["-y", "-v", "error", "-ss", String(Math.max(0, skip)), "-i", src, "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", "-movflags", "+faststart", `${base}.mp4`]);
    if (kind === "both") execFileSync("ffmpeg", ["-y", "-v", "error", "-i", `${base}.mp4`, "-vf", "fps=10,scale=1100:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=none", `${base}.gif`]);
  }));
  console.log("video", name);
}
const filterBtn = f => f.getByRole("button", { name: /Filter board/ }).first().click();
const type = async f => { await f.locator("input").first().pressSequentially("PR", { delay: 60 }); };
const head = p => p.locator("p,h1").filter({ hasText: /waiting on you|All clear|task for you|Nothing needs/ }).first().innerText();
const task = f => f.getByText("Approve App Store privacy").first().click({ force: true });
await Promise.all([
  still("1-all-clear", "Filtering the board while 4 questions wait", P7, desk, 620, async p => { await filterBtn(p); await type(p); await wait(p, 900); return head(p); }),
  still("2-dividers", "Divider lines between rows (Chrome, high-resolution phone screen)", P7, phone, 390, async p => { await p.getByRole("heading", { name: "Active agents" }).evaluate(e => window.scrollTo(0, e.getBoundingClientRect().top + scrollY - 70)); await wait(p, 700); return p.locator("[aria-hidden=true].pointer-events-none").count(); }),
  still("3-task-title", "Opening a task", P7, desk, 620, async p => { await task(p); await wait(p, 700); return p.getByText("Approve App Store privacy nutrition label", { exact: true }).count(); }),
  still("4-failed", "Failed runs in their own list", P8, desk, 620, async p => { await p.getByRole("heading", { name: "Your tasks" }).evaluate(e => window.scrollTo(0, e.getBoundingClientRect().top + scrollY - 70)); await wait(p, 700); return p.locator("h2").allInnerTexts(); }),
]);
await Promise.all([
  video("1-all-clear", "Filtering the board while 4 questions wait", P7, [["Open the filter", filterBtn], ["Type “PR”: no question has been answered", type], ["Close the filter: the 4 questions are still there", f => f.getByRole("button", { name: "Close filter" }).click()]]),
  video("3-task-title", "Opening a task", P7, [["Scroll to the tasks", f => f.getByRole("heading", { name: "Your tasks" }).evaluate(e => e.scrollIntoView({ block: "start" }))], ["Open the first task: is the title repeated?", task]]),
]);
await video("4-failed", "Failed runs in their own list", P8, [["Click “1 failed” in the summary", f => f.getByRole("button", { name: "1 failed" }).click()]]);
await b.close();
