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

const toTasks = p => p.getByRole("heading", { name: "Your tasks" }).evaluate(e => window.scrollTo(0, e.getBoundingClientRect().top + scrollY - 70));
await still("3-task-title", "Opening a task", P7, desk, 620, async p => { await toTasks(p); await task(p); await p.mouse.move(5, 690); await wait(p, 700); return p.getByText("Approve App Store privacy nutrition label", { exact: true }).count(); }, async p => ({ clip: { x: 0, y: 0, width: 720, height: 420 } }));
// Dividers: the fault only exists at 2x, which video capture does not do, so film it frame by frame
{
  const dir = `${out}/raw-2-frames`; mkdirSync(dir, { recursive: true });
  await Promise.all([["before", B], ["after", P7]].map(async ([k, port]) => {
    const p = await open(port, { ...phone, viewport: { width: 390, height: 620 } });
    const start = await p.getByRole("heading", { name: "Active agents" }).evaluate(e => e.getBoundingClientRect().top + scrollY - 420);
    for (let i = 0; i < 48; i++) { await p.evaluate(y => window.scrollTo(0, y), start + Math.min(36, Math.max(0, i - 6)) * 11); await p.screenshot({ path: `${dir}/${k}-${String(i).padStart(3, "0")}.png` }); }
    await p.context().close();
  }));
  const bar = await (await b.newContext({ viewport: { width: 800, height: 70 }, deviceScaleFactor: 2 })).newPage();
  for (const k of ["before", "after"]) { await bar.setContent(`<style>${css}body{padding:16px 0 0 10px}</style><div class="t ${k[0]}" style="font-size:18px">${k === "before" ? "Before: some lines are missing" : "After: every line shows"}</div>`); await bar.screenshot({ path: `${dir}/bar-${k}.png`, clip: { x: 0, y: 0, width: 390, height: 60 } }); }
  const enc = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-movflags", "+faststart"], ff = a => execFileSync("ffmpeg", ["-y", "-v", "error", ...a]);
  const one = (i, j, o) => `[${i}:v][${j}:v]vstack[${o}]`;
  for (const k of ["before", "after"]) ff(["-framerate", "10", "-loop", "1", "-t", "4.8", "-i", `${dir}/bar-${k}.png`, "-framerate", "10", "-i", `${dir}/${k}-%03d.png`, "-filter_complex", one(0, 1, "o"), "-map", "[o]", ...enc, `${out}/2-dividers-${k}.mp4`]);
  ff(["-i", `${out}/2-dividers-before.mp4`, "-i", `${out}/2-dividers-after.mp4`, "-filter_complex", "[0:v]pad=iw+40:ih:0:0:color=0xe9e9ec[l];[l][1:v]hstack", ...enc, `${out}/2-dividers-before-after.mp4`]);
  ff(["-i", `${out}/2-dividers-before-after.mp4`, "-vf", "split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=none", `${out}/2-dividers-before-after.gif`]);
}
// Page structure: invisible on screen, so draw what a screen reader is given
{
  const got = {};
  await Promise.all([["before", B], ["after", P7]].map(async ([k, port]) => {
    const p = await open(port, desk);
    got[k] = await p.evaluate(() => { const n = e => [...e.childNodes].map(c => c.nodeType === 3 ? c.textContent : c.getAttribute?.("aria-hidden") === "true" ? "" : n(c)).join("").trim();
      return { mains: document.querySelectorAll("main").length, heads: [...document.querySelectorAll("h1,h2")].map(h => [h.tagName, n(h), !!h.closest("button")]) }; });
    const q = await (await b.newContext({ viewport: { width: 620, height: 420 }, deviceScaleFactor: 2 })).newPage();
    await q.setContent(`<style>${css}body{background:#fff;padding:28px;font-size:18px;line-height:1.75}small{color:#666;font-size:14px}</style><b>Main regions: ${got[k].mains}</b><br><small>There should be exactly one</small><br><br><b>Headings, in reading order</b>${got[k].heads.map(([t, x, btn]) => `<div style="padding-left:${t === "H1" ? 0 : 28}px">${t === "H1" ? "Page heading" : "Section"}: <b>${x}</b>${btn ? " <small>(inside a button)</small>" : ""}</div>`).join("")}`);
    await q.screenshot({ path: `${out}/5-structure-${k}.png` });
  }));
  await combine("5-structure", "What a screen reader is given", 620); console.log(JSON.stringify(got));
}
await b.close();
