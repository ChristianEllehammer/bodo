import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { executeLocalT3Action, formatT3CliError, resolveFallbackT3Binaries } from "../src/t3/actions";

function writeExecutableScript(filePath: string, body: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, body, "utf8");
  chmodSync(filePath, 0o755);
}

describe("T3 CLI service-state.json fallback", () => {
  test("prefers activeVersion from service-state.json when present, then falls back to newest version", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "bodo-t3-fallback-"));
    try {
      const older = path.join(dir, "runtime", "versions", "0.1.15-nightly", "t3");
      const active = path.join(dir, "runtime", "versions", "0.1.16-nightly", "t3");
      const newest = path.join(dir, "runtime", "versions", "0.1.17-nightly", "t3");

      writeExecutableScript(older, "#!/bin/sh\necho older\n");
      writeExecutableScript(active, "#!/bin/sh\necho active\n");
      writeExecutableScript(newest, "#!/bin/sh\necho newest\n");

      const now = Date.now() / 1000;
      utimesSync(older, now - 300, now - 300);
      utimesSync(active, now - 200, now - 200);
      utimesSync(newest, now - 10, now - 10);

      writeFileSync(
        path.join(dir, "runtime", "service-state.json"),
        JSON.stringify({ protocol: 4, activeVersion: "0.1.16-nightly" }),
        "utf8"
      );

      const resolved = resolveFallbackT3Binaries(dir);
      expect(resolved[0]).toBe(path.resolve(active));
      expect(resolved[1]).toBe(path.resolve(newest));
      expect(resolved[2]).toBe(path.resolve(older));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("retries once with activeVersion binary when primary t3 shim fails with ENOENT / exit 127", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "bodo-t3-retry-"));
    try {
      // Simulate a broken shim pointing to a pruned runtime version
      const staleShim = path.join(dir, "stale-t3");
      writeExecutableScript(
        staleShim,
        `#!/bin/sh\nexec "${path.join(dir, "runtime", "versions", "0.1.12-pruned", "t3")}" "$@"\n`
      );

      // Real installed version referenced by service-state.json
      const goodBin = path.join(dir, "runtime", "versions", "0.1.17-nightly", "t3");
      writeExecutableScript(
        goodBin,
        `#!/bin/sh\necho '{"delivered":true,"via":"fallback"}'\n`
      );
      writeFileSync(
        path.join(dir, "runtime", "service-state.json"),
        JSON.stringify({ protocol: 4, activeVersion: "0.1.17-nightly" }),
        "utf8"
      );

      const res = await executeLocalT3Action(
        { action: "send", threadId: "thr_123", message: "hello" },
        dir,
        staleShim
      );
      expect(res.ok).toBe(true);
      expect(res.output).toEqual({ delivered: true, via: "fallback" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("falls back to newest installed version when service-state.json points to a pruned version", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "bodo-t3-newest-"));
    try {
      const missingPrimary = path.join(dir, "nonexistent-t3");
      const newestBin = path.join(dir, "runtime", "versions", "0.1.18-nightly", "t3");
      writeExecutableScript(
        newestBin,
        `#!/bin/sh\necho '{"ok":true,"version":"0.1.18-nightly"}'\n`
      );
      // service-state.json still lists pruned 0.1.12
      writeFileSync(
        path.join(dir, "runtime", "service-state.json"),
        JSON.stringify({ protocol: 4, activeVersion: "0.1.12-pruned" }),
        "utf8"
      );

      const res = await executeLocalT3Action(
        { action: "show", threadId: "thr_999" },
        dir,
        missingPrimary
      );
      expect(res.ok).toBe(true);
      expect(res.output).toEqual({ ok: true, version: "0.1.18-nightly" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("prefers desktop t3Home/bin/t3 ahead of runtime/versions and falls back on MigrationError", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "bodo-t3-migration-"));
    try {
      const stalePrimary = path.join(dir, "stale-primary-t3");
      const desktopBin = path.join(dir, "bin", "t3");
      const callsFile = path.join(dir, "primary-calls.log");
      writeExecutableScript(
        stalePrimary,
        `#!/bin/sh
echo call >> "${callsFile}"
cat >&2 <<'EOF'
[20:47:24.619] ERROR (#2): MigrationError: This T3 Code build does not support database migration 149_HomeWidgetInlineWorkOutput. Its latest migration is 144.
    at file:///Users/brijr/.t3/runtime/versions/0.1.17-nightly.20261214.6214/binCli.mjs:3589:42
    at checkMigrations (file:///Users/brijr/.t3/runtime/versions/0.1.17-nightly.20261214.6214/binCli.mjs:3589:539)
EOF
exit 1
`
      );
      writeExecutableScript(
        desktopBin,
        `#!/bin/sh\necho '{"delivered":true,"via":"desktop-bin"}'\n`
      );

      const resolved = resolveFallbackT3Binaries(dir);
      expect(resolved[0]).toBe(path.resolve(desktopBin));

      const first = await executeLocalT3Action(
        { action: "send", threadId: "thr_123", message: "hello" },
        dir,
        stalePrimary
      );
      expect(first.ok).toBe(true);
      expect(first.output).toEqual({ delivered: true, via: "desktop-bin" });

      // Second call uses the cached working binary without re-running stalePrimary
      const second = await executeLocalT3Action(
        { action: "send", threadId: "thr_123", message: "hello again" },
        dir,
        stalePrimary
      );
      expect(second.ok).toBe(true);
      expect(second.output).toEqual({ delivered: true, via: "desktop-bin" });
      expect(await Bun.file(callsFile).text()).toBe("call\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("continues past outdated desktop bin/t3 to newer runtime/versions on MigrationError", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "bodo-t3-desktop-old-"));
    try {
      const missingPrimary = path.join(dir, "missing-t3");
      const oldDesktopBin = path.join(dir, "bin", "t3");
      const newerRuntimeBin = path.join(dir, "runtime", "versions", "0.1.18-nightly", "t3");

      writeExecutableScript(
        oldDesktopBin,
        `#!/bin/sh\necho "MigrationError: This T3 Code build does not support database migration 150." >&2\nexit 1\n`
      );
      writeExecutableScript(
        newerRuntimeBin,
        `#!/bin/sh\necho '{"ok":true,"via":"newer-runtime"}'\n`
      );

      const res = await executeLocalT3Action(
        { action: "show", threadId: "thr_456" },
        dir,
        missingPrimary
      );
      expect(res.ok).toBe(true);
      expect(res.output).toEqual({ ok: true, via: "newer-runtime" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("strips Effect timestamps and JS stack frames from surfaced CLI errors", () => {
    const raw = `[20:47:24.619] ERROR (#2): MigrationError: This T3 Code build does not support database migration 149_HomeWidgetInlineWorkOutput. Its latest migration is 144.
    at file:///Users/brijr/.t3/runtime/versions/0.1.17/binCli.mjs:3589:42
    at checkMigrations (file:///Users/brijr/.t3/runtime/versions/0.1.17/binCli.mjs:3589:539)`;

    expect(formatT3CliError(raw)).toBe(
      "MigrationError: This T3 Code build does not support database migration 149_HomeWidgetInlineWorkOutput. Its latest migration is 144."
    );
  });
});
