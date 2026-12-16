import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { T3ActionRequest } from "../shared/types";
import { defaultT3Home } from "./reader";

const STALE_BINARY_RE = /no such file or directory|cannot execute|not found|enoent/i;

function isMissingBinaryFailure(exit: number | null, message: string): boolean {
  if (exit === 126 || exit === 127) return true;
  return STALE_BINARY_RE.test(message);
}

/**
 * Resolves fallback `t3` runtime binaries under `t3Home/runtime/versions/`.
 * Prefers `service-state.json`'s `activeVersion` when present on disk, then
 * falls back to installed versions ordered newest-first.
 */
export function resolveFallbackT3Binaries(t3Home = defaultT3Home()): string[] {
  const binName = process.platform === "win32" ? "t3.exe" : "t3";
  const versionsDir = path.join(t3Home, "runtime", "versions");
  const candidates: string[] = [];
  const seen = new Set<string>();

  const pushIfPresent = (p: string) => {
    const resolved = path.resolve(p);
    if (seen.has(resolved)) return;
    try {
      const st = statSync(resolved);
      if (st.isFile()) {
        seen.add(resolved);
        candidates.push(resolved);
      }
    } catch {
      // Missing or unreadable
    }
  };

  const stateFile = path.join(t3Home, "runtime", "service-state.json");
  if (existsSync(stateFile)) {
    try {
      const parsed = JSON.parse(readFileSync(stateFile, "utf8")) as { activeVersion?: unknown };
      if (typeof parsed.activeVersion === "string" && parsed.activeVersion.trim()) {
        pushIfPresent(path.join(versionsDir, parsed.activeVersion.trim(), binName));
      }
    } catch {
      // Malformed service-state.json — fall through to scanning versionsDir
    }
  }

  if (existsSync(versionsDir)) {
    try {
      const entries = readdirSync(versionsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => {
          const binPath = path.join(versionsDir, e.name, binName);
          let mtimeMs = -1;
          try {
            const st = statSync(binPath);
            if (st.isFile()) mtimeMs = st.mtimeMs;
          } catch {
            // Missing binary in this version dir
          }
          return { name: e.name, binPath, mtimeMs };
        })
        .filter((e) => e.mtimeMs >= 0)
        .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));

      for (const entry of entries) {
        pushIfPresent(entry.binPath);
      }
    } catch {
      // Unreadable versionsDir
    }
  }

  return candidates;
}

async function spawnT3(
  bin: string,
  args: string[]
): Promise<{ ok: boolean; exit: number | null; output?: unknown; error?: string }> {
  try {
    const proc = Bun.spawn([bin, ...args], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const exit = await proc.exited;
    if (exit !== 0) {
      return {
        ok: false,
        exit,
        error: stderr.trim() || stdout.trim() || `t3 exited with code ${exit}`,
      };
    }
    const trimmed = stdout.trim();
    if (!trimmed) return { ok: true, exit: 0, output: { ok: true } };
    try {
      return { ok: true, exit: 0, output: JSON.parse(trimmed) };
    } catch {
      return { ok: true, exit: 0, output: trimmed };
    }
  } catch (err) {
    return {
      ok: false,
      exit: null,
      error: `Failed to execute t3 CLI: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function runT3Cli(
  args: string[],
  t3Home: string,
  primaryBin = "t3"
): Promise<{ ok: boolean; output?: unknown; error?: string }> {
  const first = await spawnT3(primaryBin, args);
  if (first.ok) return { ok: true, output: first.output };

  if (isMissingBinaryFailure(first.exit, first.error ?? "")) {
    const fallbacks = resolveFallbackT3Binaries(t3Home);
    for (const fallbackBin of fallbacks) {
      if (fallbackBin === primaryBin) continue;
      const retry = await spawnT3(fallbackBin, args);
      if (retry.ok) return { ok: true, output: retry.output };
      if (!isMissingBinaryFailure(retry.exit, retry.error ?? "")) {
        return { ok: false, error: retry.error };
      }
    }
  }

  return { ok: false, error: first.error };
}

export async function executeLocalT3Action(
  req: T3ActionRequest,
  t3Home = defaultT3Home(),
  t3Bin = "t3"
): Promise<{ ok: boolean; output?: unknown; error?: string }> {
  const baseArgs = ["--base-dir", t3Home];

  switch (req.action) {
    case "start": {
      if (!req.project?.trim() || !req.message?.trim()) {
        return { ok: false, error: "`project` and `message` are required for T3 start." };
      }
      const args = ["thread", "start", ...baseArgs, "--json"];
      if (req.title?.trim()) {
        args.push("--title", req.title.trim());
      } else {
        args.push("--generate-title");
      }
      if (req.worktree?.trim()) {
        args.push("--worktree", req.worktree.trim());
      }
      if (req.branch?.trim()) {
        args.push("--branch", req.branch.trim());
      }
      args.push(req.project.trim(), req.message.trim());
      return runT3Cli(args, t3Home, t3Bin);
    }

    case "send": {
      if (!req.threadId?.trim() || !req.message?.trim()) {
        return { ok: false, error: "`threadId` and `message` are required for T3 send." };
      }
      return runT3Cli(
        [
          "thread",
          "send",
          ...baseArgs,
          "--json",
          req.threadId.trim(),
          req.message.trim(),
        ],
        t3Home,
        t3Bin
      );
    }

    case "show": {
      if (!req.threadId?.trim()) {
        return { ok: false, error: "`threadId` is required for T3 show." };
      }
      return runT3Cli(["thread", "show", ...baseArgs, "--json", req.threadId.trim()], t3Home, t3Bin);
    }

    case "signal": {
      if (!req.runId?.trim() || !req.waitName?.trim()) {
        return { ok: false, error: "`runId` and `waitName` are required for T3 signal." };
      }
      const payload = JSON.stringify(req.value ?? {});
      return runT3Cli(
        [
          "workflow",
          "signal",
          ...baseArgs,
          "--run",
          req.runId.trim(),
          "--wait",
          req.waitName.trim(),
          payload,
        ],
        t3Home,
        t3Bin
      );
    }

    default:
      return { ok: false, error: `Unknown T3 action: ${String(req.action)}` };
  }
}
