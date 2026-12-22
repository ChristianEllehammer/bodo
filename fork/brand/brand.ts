/**
 * Gives a copy of the fork its own name, icon and on-screen label, so dev, uat
 * and production can sit side by side on a phone's home screen. Runs on the
 * built web files only, and only when lane.sh sets BODO_LANE.
 */
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const LANES: Record<string, { name: string; label: string; color: string }> = {
  dev: { name: "Bodo Dev", label: "DEV", color: "#B45309" },
  uat: { name: "Bodo UAT", label: "UAT", color: "#6D28D9" },
  production: { name: "Bodo Prod", label: "PROD", color: "#047857" },
};

const ICONS = [
  "apple-touch-icon.png",
  "icon-192.png",
  "icon-512.png",
  "icon-maskable-512.png",
  "icon.svg",
  "favicon.svg",
  "favicon.ico",
];

export async function brand(outDir: string, lane: string): Promise<void> {
  const copy = LANES[lane];
  if (!copy) throw new Error(`Unknown BODO_LANE: ${lane}`);

  await Promise.all(
    ICONS.map((file) => copyFile(path.join(import.meta.dir, lane, file), path.join(outDir, file)))
  );

  const manifestFile = path.join(outDir, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
  manifest.name = manifest.short_name = copy.name;
  await writeFile(manifestFile, JSON.stringify(manifest, null, 2) + "\n");

  const root = path.resolve(import.meta.dir, "../..");
  const id = Bun.spawnSync(["/bin/sh", path.join(root, "fork", "build-id.sh"), root]);
  if (!id.success) throw new Error("fork/build-id.sh failed: " + id.stderr.toString());
  const label = `${copy.label} · ${id.stdout.toString().trim()}`;

  // A coloured line along the top of the screen with the copy's name and build under it
  const style = `<style>
      body::before, body::after { position: fixed; pointer-events: none; z-index: 100; top: env(safe-area-inset-top, 0px); }
      body::before { content: ""; left: 0; right: 0; height: 3px; background: ${copy.color}; }
      body::after { content: "${label}"; white-space: nowrap; left: 50%; transform: translateX(-50%); padding: 3px 10px 2px; border-radius: 0 0 8px 8px; background: ${copy.color}; color: #fff; font: 700 11px/1.2 system-ui, sans-serif; letter-spacing: 0.04em; }
    </style>`;
  const indexFile = path.join(outDir, "index.html");
  const index = await readFile(indexFile, "utf8");
  await writeFile(
    indexFile,
    index
      .replace('apple-mobile-web-app-title" content="Bodo"', `apple-mobile-web-app-title" content="${copy.name}"`)
      .replace("<title>Bodo</title>", `<title>${copy.name}</title>`)
      .replace("</head>", `${style}\n  </head>`)
  );
}
