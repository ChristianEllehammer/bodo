import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { executeLocalT3Action, resolveFallbackT3Binaries } from "../src/t3/actions";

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
});
