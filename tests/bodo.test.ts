import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { startBoardServer } from "../src/server";
import type { BoardState } from "../src/shared/types";
import { getT3DbPath, T3LocalReader } from "../src/t3/reader";

describe("bodo server, REST API, and Streamable HTTP MCP", () => {
  test("full lifecycle: post, presence, needs-you, choices, reply, MCP tools, and T3 sync", async () => {
    const running = startBoardServer({
      port: 0,
      hostname: "127.0.0.1",
      dbPath: ":memory:",
      hubHost: "test-studio",
      boardUrl: "http://127.0.0.1:3999",
    });

    const base = `http://127.0.0.1:${running.server.port}`;

    try {
      // 1. MCP initialize
      const initRes = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-03-26", clientInfo: { name: "test", version: "1.0" } },
        }),
      });
      expect(initRes.status).toBe(200);
      const initJson = (await initRes.json()) as {
        result: { serverInfo: { name: string }; instructions: string };
      };
      expect(initJson.result.serverInfo.name).toBe("bodo");
      expect(initJson.result.instructions).toContain("bodo_read");
      const sessionId = initRes.headers.get("mcp-session-id")!;
      expect(sessionId).toBeTruthy();

      // 2. MCP tools/list exposes all 5 tools including bodo_ask and bodo_t3
      const listRes = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", "mcp-session-id": sessionId },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      });
      const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
      expect(listJson.result.tools.map((t) => t.name)).toEqual([
        "bodo_read",
        "bodo_ask",
        "bodo_post",
        "bodo_reply",
        "bodo_t3",
      ]);

      // 3. MCP bodo_post (needs-you with choices + directed @to handoff)
      const postRes = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", "mcp-session-id": sessionId },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "bodo_post",
            arguments: {
              agent: "claude",
              host: "mbp-16",
              repo: "shape",
              branch: "ui-polish",
              to: "codex",
              state: "needs-you",
              message: "Ready to review PR #42",
              choices: ["Approve & merge", "Hold for changes"],
            },
          },
        }),
      });
      const postJson = (await postRes.json()) as {
        result: { content: Array<{ text: string }> };
      };
      const text = postJson.result.content[0]!.text;
      expect(text).toContain("Posted [needs-you]");
      const postId = text.match(/post_[a-f0-9]+/)![0]!;

      // 4. Overlap warning when another agent starts working on same repo + branch
      const overlapRes = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", "mcp-session-id": sessionId },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "bodo_post",
            arguments: {
              agent: "codex",
              host: "mac-mini",
              repo: "shape",
              branch: "ui-polish",
              state: "working",
              message: "Auditing layout tokens",
            },
          },
        }),
      });
      const overlapJson = (await overlapRes.json()) as {
        result: { content: Array<{ text: string }> };
      };
      expect(overlapJson.result.content[0]!.text).toContain("overlapping active work");

      // 5. Long-poll wait_seconds wakes up immediately when a reply arrives
      const waitPromise = fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", "mcp-session-id": sessionId },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            name: "bodo_reply",
            arguments: { post_id: postId, action: "read", wait_seconds: 5 },
          },
        }),
      });

      await Bun.sleep(40);
      const replyRes = await fetch(`${base}/api/posts/${postId}/replies`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "Approve & merge", author: "you", source: "human" }),
      });
      expect(replyRes.status).toBe(201);

      const waitJson = (await (await waitPromise).json()) as {
        result: { content: Array<{ text: string }> };
      };
      expect(waitJson.result.content[0]!.text).toContain("Approve & merge");

      // 6. bodo_read with `for: "codex"` surfaces FOR YOU block and inlines reply text
      const readRes = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", "mcp-session-id": sessionId },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: { name: "bodo_read", arguments: { for: "codex" } },
        }),
      });
      const readJson = (await readRes.json()) as {
        result: { content: Array<{ text: string }> };
      };
      const summary = readJson.result.content[0]!.text;
      expect(summary).toContain("FOR YOU (1):");
      expect(summary).toContain("→ @codex");
      expect(summary).toContain("↳ you");
      expect(summary).toContain("Approve & merge");

      // 7. Agent-to-agent resolve via bodo_reply(resolve: true)
      const blockerRes = await fetch(`${base}/api/posts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          agent: "claude",
          host: "mbp-16",
          repo: "bodo",
          branch: "feat/a",
          state: "blocked",
          message: "Need schema confirmation",
        }),
      });
      const blocker = (await blockerRes.json()) as { id: string };

      const unblockRes = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", "mcp-session-id": sessionId },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: {
            name: "bodo_reply",
            arguments: {
              post_id: blocker.id,
              author: "codex",
              message: "Schema verified, proceed.",
              resolve: true,
            },
          },
        }),
      });
      const unblockJson = (await unblockRes.json()) as {
        result: { content: Array<{ text: string }> };
      };
      expect(unblockJson.result.content[0]!.text).toContain("resolved");

      const stateAfter = (await (await fetch(`${base}/api/state`)).json()) as {
        needsYou: Array<{ id: string }>;
      };
      expect(stateAfter.needsYou.length).toBe(0);

      // 8. /llms.txt renders instructions
      const llms = await (await fetch(`${base}/llms.txt`)).text();
      expect(llms).toContain("Streamable HTTP");
      expect(llms).toContain("wait=55");
    } finally {
      running.stop();
    }
  });

  test("refuses cross-site browser requests but allows same-origin and non-browser clients", async () => {
    const running = startBoardServer({
      port: 0,
      hostname: "127.0.0.1",
      dbPath: ":memory:",
      hubHost: "test-studio",
      boardUrl: "https://test-studio.example.ts.net:8443",
    });
    const base = `http://127.0.0.1:${running.server.port}`;
    const post = (headers: Record<string, string>) =>
      fetch(`${base}/api/posts`, {
        method: "POST",
        headers,
        body: JSON.stringify({ agent: "x", message: "hi" }),
      });

    try {
      // text/plain skips the CORS preflight, so the Origin check has to catch it
      const evil = await post({ origin: "https://evil.example", "content-type": "text/plain" });
      expect(evil.status).toBe(403);
      expect(evil.headers.get("access-control-allow-origin")).toBeNull();
      expect((await post({ origin: "null" })).status).toBe(403);
      expect((await post({ origin: "http://127.0.0.1:1" })).status).toBe(403);
      expect((await post({ host: "rebound.evil.example" })).status).toBe(403);
      expect(
        (await fetch(`${base}/mcp`, { method: "POST", headers: { origin: "https://evil.example" }, body: "{}" })).status
      ).toBe(403);
      expect(
        (await fetch(`${base}/api/state`, { headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" } }))
          .status
      ).toBe(403);

      expect((await post({})).status).toBe(201);
      expect((await post({ origin: base })).status).toBe(201);
      expect((await post({ origin: "https://test-studio.example.ts.net:8443" })).status).toBe(201);
      expect((await post({ host: "test-studio:3333", origin: "http://test-studio:3333" })).status).toBe(201);
    } finally {
      running.stop();
    }
  });

  test("agents reliably get answers back, and bad input is explained", async () => {
    const running = startBoardServer({
      port: 0,
      hostname: "127.0.0.1",
      dbPath: ":memory:",
      hubHost: "test-studio",
    });
    const base = `http://127.0.0.1:${running.server.port}`;
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      const { result } = (await res.json()) as {
        result: { isError?: boolean; content: Array<{ text: string }> };
      };
      return { text: result.content[0]!.text, isError: result.isError === true };
    };
    const http = (path: string, body: unknown = {}) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const me = { agent: "claude", host: "mbp", repo: "r", branch: "b" };
    const ask = async (message: string) =>
      (await call("bodo_post", { ...me, state: "needs-you", message })).text.match(/post_\w+/)![0];
    const human = (id: string, message: string) =>
      http(`/api/posts/${id}/replies`, { author: "you", source: "human", message, resolve: true });

    try {
      // Closing a question wakes the waiting agent
      const q1 = await ask("q1");
      const started = Date.now();
      setTimeout(() => void http(`/api/posts/${q1}/resolve`), 50);
      const woke = await call("bodo_reply", { post_id: q1, wait_seconds: 5 });
      expect(Date.now() - started).toBeLessThan(2000);
      expect(woke.text).toContain("Closed without a reply");

      // A timeout says what to do next
      const q2 = await ask("q2");
      const timedOut = await call("bodo_reply", { post_id: q2, wait_seconds: 1 });
      expect(timedOut.text).toContain("wait again");
      expect(timedOut.text).toContain('bodo_read(for="claude")');

      // An answer that arrives after the turn ended shows up, over MCP and HTTP, until acted on
      await human(q2, "pick b");
      expect((await call("bodo_read", { for: "@Claude" })).text).toContain("ANSWERS TO YOUR POSTS (1");
      const overHttp = await (await fetch(`${base}/api/read?for=claude`)).text();
      expect(overHttp).toContain("pick b");
      expect(overHttp).toContain("[needs-you, answered]");
      expect((await call("bodo_read", { for: "codex" })).text).not.toContain("ANSWERS");
      const next = await call("bodo_post", { ...me, state: "working", message: "on it" });
      expect(next.text).toContain("pick b");
      expect((await call("bodo_read", { for: "claude" })).text).not.toContain("ANSWERS");

      // done without the branch clears the only row it can mean, and no more than that
      const working = () => running.hub.getState().now.agents.length;
      expect(working()).toBe(1);
      await call("bodo_post", { agent: "claude", repo: "r", state: "done", message: "done" });
      expect(working()).toBe(0);
      await call("bodo_post", { ...me, branch: "x", state: "working", message: "1" });
      await call("bodo_post", { ...me, branch: "y", state: "working", message: "2" });
      const vague = await call("bodo_post", { agent: "claude", repo: "r", state: "done", message: "done" });
      expect(working()).toBe(2);
      expect(vague.text).toContain("still shown as active on mbp (");
      await call("bodo_post", { ...me, branch: "x", state: "done", message: "done" });
      expect(working()).toBe(1);

      // Bad input fails with the fix, and nothing is posted
      const before = running.db.listPosts({ limit: 200 }).length;
      for (const [args, hint] of [
        [{ agent: "a", message: "m", status: "done" }, "unknown field `status`"],
        [{ agent: "a", message: "m", state: "finished" }, "working, blocked, needs-you, todo, done, note"],
        [{ message: "m" }, "`agent` is required"],
        [{ agent: "a", message: "  " }, "`message` is required"],
        [{ agent: "a", message: "m", choices: "Yes,No" }, "array of strings"],
        [{ agent: "a", message: "m", choices: ["Yes", "No"], recommended: "Maybe" }, "`recommended` must be one of `choices`: Yes, No"],
        [{ agent: "a", message: "m", recommended: "Yes" }, "`recommended` needs `choices`"],
      ] as const) {
        const res = await call("bodo_post", args);
        expect(res.isError).toBe(true);
        expect(res.text).toContain(hint);
        const viaHttp = await http("/api/posts", args);
        expect(viaHttp.status).toBe(400);
        expect(((await viaHttp.json()) as { error: string }).error).toContain(hint);
      }
      expect(running.db.listPosts({ limit: 200 }).length).toBe(before);

      // A recommendation is shown, matched whatever its case, and answers nothing by itself
      const rec = { ...me, agent: "recommender", state: "needs-you", message: "Which?", choices: [" Yes", "No"] };
      for (const recommended of ["yes", " Yes "]) {
        const res = await http("/api/posts", { ...rec, recommended });
        expect(((await res.json()) as { recommended: string }).recommended).toBe("Yes");
      }
      const recItem = running.hub.getState().needsYou.find((i) => i.actor === "recommender");
      expect(recItem?.kind === "post" && recItem.recommended).toBe("Yes");
      expect(recItem?.kind === "post" && recItem.replies.length).toBe(0);
      await call("bodo_post", { ...rec, recommended: undefined, message: "No view" });
      expect(running.db.listUnresolvedAttentionPosts()[0]!.recommended).toBeNull();
      await call("bodo_post", { ...rec, state: "done", message: "done", choices: undefined });

      // A curl reply without a source must not pass as the human
      const q3 = await ask("q3");
      await http(`/api/posts/${q3}/replies`, { author: "codex", message: "fyi" });
      expect(running.db.getPost(q3)!.resolvedAt).toBeNull();

      // Discovery
      for (const p of ["/llms.txt", "/AGENTS.md", "/.well-known/llms.txt"]) {
        expect(await (await fetch(base + p)).text()).toContain("## The loop");
      }
      const wrong = await fetch(`${base}/nope`);
      expect([404, 503]).toContain(wrong.status);
    } finally {
      running.stop();
    }
  });

  test("working rows don't outlive the work", () => {
    const { hub, db, stop } = startBoardServer({
      port: 0,
      dbPath: ":memory:",
      hubHost: "studio",
      boardUrl: "http://127.0.0.1:3999",
    });
    const rows = () => hub.getState().now.agents;
    const folded = () => hub.getState().now.t3Threads.filter((t) => t.post);
    const me = { agent: "claude", host: "studio", repo: "gui", branch: "main" };
    const thread = (id: string, runStatus: string) => ({
      id, host: "studio", t3Url: null, projectId: "p", projectTitle: "gui", title: id,
      provider: "claudeAgent", branch: "main", worktreePath: null, isSubagent: false,
      parentThreadId: null, runStatus: runStatus as "running", latestMessage: null,
      updatedAt: new Date().toISOString(), pullRequests: [], pendingRequests: [],
    });
    const sync = (...threads: ReturnType<typeof thread>[]) =>
      hub.syncT3Node({ host: "studio", t3Url: null, relayUrl: null, projects: [], threads, workflowQuestions: [] });
    const age = (minutes: number) =>
      db.db.query("UPDATE presence SET updated_at = ?1").run(new Date(Date.now() - minutes * 60_000).toISOString());

    try {
      // The same repo, written another way
      for (const repo of ["brijr/gui", "GUI", "git@github.com:brijr/gui.git", "https://github.com/brijr/gui/"]) {
        hub.createPost({ ...me, state: "working", message: "on it" });
        expect(rows().length).toBe(1);
        hub.createPost({ ...me, repo, state: "done", message: "done" });
        expect(rows().length).toBe(0);
      }
      expect(hub.getState({ repo: "brijr/gui" }).stream.length).toBeGreaterThan(0);

      // A linked row ends when its thread stops, or is gone, but not before it was seen running
      for (const stopped of [[thread("t1", "completed")], []]) {
        hub.createPost({ ...me, threadId: "t1", state: "working", message: "on it" });
        sync();
        expect(rows().length).toBe(1);
        // While it runs, the thread's row carries the post instead of a second row
        sync(thread("t1", "running"));
        expect(rows().length).toBe(0);
        expect(folded().map((t) => [t.id, t.post?.message])).toEqual([["t1", "on it"]]);
        sync(...stopped);
        expect(rows().length).toBe(0);
        expect(folded().length).toBe(0);
      }

      // Once an agent says which thread it is in, its earlier row is that thread.
      // Other agents and branches, and unlinked rows after it, are left alone.
      hub.createPost({ ...me, state: "working", message: "before it knew its thread" });
      hub.createPost({ ...me, agent: "codex", state: "working", message: "someone else" });
      hub.createPost({ ...me, branch: "feat", state: "working", message: "another branch" });
      hub.createPost({ ...me, threadId: "t2", state: "working", message: "a" });
      expect(rows().map((r) => r.message).sort()).toEqual(["a", "another branch", "someone else"]);
      hub.createPost({ ...me, state: "working", message: "terminal session" });
      sync(thread("t2", "running"));
      hub.syncT3Node({ host: "laptop", t3Url: null, relayUrl: null, projects: [], threads: [], workflowQuestions: [] });
      expect(folded().length).toBe(1);
      expect(rows().length).toBe(3);
      sync();
      expect(rows().map((r) => r.message).sort()).toEqual(["another branch", "someone else", "terminal session"]);
      for (const own of [me, { ...me, agent: "codex" }, { ...me, branch: "feat" }]) {
        hub.createPost({ ...own, state: "done", message: "done" });
      }
      expect(rows().length).toBe(0);

      // Two threads on one branch are two rows; done ends only its own, from any branch
      hub.createPost({ ...me, threadId: "t3", state: "working", message: "a" });
      hub.createPost({ ...me, threadId: "t4", state: "working", message: "b" });
      expect(rows().length).toBe(2);
      hub.createPost({ ...me, threadId: "t3", branch: "feat", state: "done", message: "done" });
      expect(rows().map((r) => r.threadId)).toEqual(["t4"]);
      hub.createPost({ ...me, threadId: "t4", branch: "feat", state: "working", message: "c" });
      expect(rows().length).toBe(1);

      // An open question outlives its thread; once answered, nobody is working on it
      const q = hub.createPost({ ...me, threadId: "t4", state: "needs-you", message: "a or b?" });
      sync(thread("t4", "running"));
      sync();
      expect(hub.getState().needsYou.length).toBe(1);
      hub.createReply({ postId: q.id, message: "a", source: "human" });
      sync();
      expect(rows().length).toBe(0);

      // A thread isn't warned about itself
      const p = hub.createPost({ ...me, threadId: "t5", state: "working", message: "a" });
      sync(thread("t5", "running"));
      expect(hub.findActiveOverlaps("brijr/gui", "main", { postId: p.id, threadId: "t5" })).toEqual([]);
      const overlaps = hub.findActiveOverlaps("gui", "main");
      expect(overlaps.length).toBe(1);
      expect(overlaps[0]).toContain('claude on studio (main): "a"');

      // Posting about another repo doesn't hide it from that repo, or the thread from its own
      hub.createPost({ ...me, threadId: "t5", repo: "docs", state: "working", message: "docs" });
      expect(hub.findActiveOverlaps("docs", "main").length).toBe(1);
      expect(hub.findActiveOverlaps("gui", "main").length).toBe(1);
      expect(hub.getState({ repo: "docs" }).now.agents.length).toBe(1);
      hub.createPost({ ...me, threadId: "t5", state: "working", message: "a" });

      // A post stays on its thread while the thread runs, however long since it posted
      age(25);
      expect(folded().length).toBe(1);
      hub.createPost({ ...me, threadId: "t5", state: "done", message: "done" });
      hub.createPost({ ...me, state: "working", message: "terminal session" });
      expect(rows()[0]!.quiet).toBe(false);
      age(25);
      expect(rows()[0]!.quiet).toBe(true);
      age(50);
      expect(rows().length).toBe(0);

      // Expired rows aren't kept forever
      age(25 * 60);
      hub.createPost({ ...me, agent: "codex", state: "note", message: "fyi" });
      expect(db.db.query("SELECT 1 FROM presence").all().length).toBe(0);
    } finally {
      stop();
    }
  });

  test("settled T3 threads stay off the board unless they are running", async () => {
    const t3Home = mkdtempSync(path.join(os.tmpdir(), "bodo-t3-"));
    mkdirSync(path.join(t3Home, "userdata"));
    const db = new Database(getT3DbPath(t3Home), { create: true });
    db.exec(`
      CREATE TABLE projection_projects (project_id, title, workspace_root, updated_at, deleted_at, archived_at);
      CREATE TABLE orchestration_v2_projection_runs (thread_id, status, requested_at, ordinal);
      CREATE TABLE orchestration_v2_projection_runtime_requests (runtime_request_id, thread_id, kind, status, created_at, payload_json);
      CREATE TABLE orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, updated_at, deleted_at, archived_at, payload_json);
      CREATE TABLE orchestration_v2_projection_messages (thread_id, role, created_at, payload_json);
      CREATE TABLE projection_thread_pull_requests (thread_id, repository, number, url);
      INSERT INTO projection_projects VALUES ('p', 'shape', '/shape', '1', NULL, NULL);
    `);
    const add = (id: string, settledOverride: string | null, status: string, updatedAt: string) => {
      db.query("INSERT INTO orchestration_v2_projection_threads VALUES (?, 'p', ?, 'claudeAgent', ?, NULL, NULL, ?)").run(
        id, id, updatedAt, JSON.stringify({ settledOverride })
      );
      db.query("INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, '1', 1)").run(id, status);
    };
    for (let i = 0; i < 40; i++) add(`settled-${i}`, "settled", i ? "completed" : "failed", "2026-12-01T10:00:00Z");
    add("open", null, "completed", "2026-12-01T09:00:00Z");
    add("kept-active", "active", "completed", "2026-12-01T08:00:00Z");
    add("settled-running", "settled", "running", "2026-12-01T07:00:00Z");
    add("settled-asking", "settled", "completed", "2026-12-01T06:00:00Z");
    db.exec("INSERT INTO orchestration_v2_projection_runtime_requests VALUES ('r', 'settled-asking', 'user-input', 'pending', '1', '{}')");
    db.close();

    const reader = new T3LocalReader({ host: "studio", t3Url: null, t3Home });
    try {
      const snap = await reader.readSnapshot();
      expect(snap!.threads.map((t) => t.id).sort()).toEqual(["kept-active", "open", "settled-asking", "settled-running"]);
    } finally {
      reader.close();
      rmSync(t3Home, { recursive: true });
    }
  });

  test("bodo_ask makes asking simple: 2 required args, auto-splits long questions, enforces >=2 choices, supports urgent", async () => {
    const running = startBoardServer({
      port: 0,
      hostname: "127.0.0.1",
      dbPath: ":memory:",
      hubHost: "studio",
      notifyMacos: false,
    });
    const base = `http://127.0.0.1:${running.server.port}`;
    try {
      const initRes = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      });
      const sessionId = initRes.headers.get("mcp-session-id")!;
      const call = async (args: Record<string, unknown>) => {
        const res = await fetch(`${base}/mcp`, {
          method: "POST",
          headers: { "content-type": "application/json", "mcp-session-id": sessionId },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "bodo_ask", arguments: args },
          }),
        });
        const j = (await res.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };
        return j.result;
      };

      // Rejects fewer than 2 choices so the human always gets tap buttons
      const oneChoice = await call({ question: "Ship it?", choices: ["Ship it"] });
      expect(oneChoice.isError).toBe(true);
      expect(oneChoice.content[0]!.text).toContain("at least 2");

      // Minimal call: only question + choices + repo, with an overlong question auto-split into message + details
      const longContext = [
        "Audited all 7 scheduled tasks on mbp-16 and reviewed every open PR.",
        "### 1. Cap review loops on UI PRs — PR #2372 hit 33 review rounds.",
        "### 2. Rotate large append-only ledgers — monitor-ledger.md is 11 MB and read every 15 minutes.",
        "### 3. Drain 16 clean open PRs sitting in the backlog with zero conflicts.",
      ].join("\n");
      const shortQ = "Apply the 3 quick cleanups now?";
      const res = await call({
        question: `${longContext}\n\n${shortQ}`,
        choices: ["Apply 3 cleanups", "Skip"],
        recommended: "Apply 3 cleanups",
        context: "Extra link: https://example.com",
        repo: "os",
        urgent: true,
      });
      expect(res.isError).toBeUndefined();
      expect(res.content[0]!.text).toContain("Asked [blocked]");

      const state = (await (await fetch(`${base}/api/state`)).json()) as BoardState;
      const card = state.needsYou.find((i) => i.kind === "post")!;
      expect(card.kind).toBe("post");
      if (card.kind === "post") {
        expect(card.state).toBe("blocked");
        expect(card.actor).toBe("os-agent");
        expect(card.message).toBe(shortQ);
        expect(card.details).toContain("monitor-ledger.md is 11 MB");
        expect(card.details).toContain("Extra link: https://example.com");
        expect(card.choices).toEqual(["Apply 3 cleanups", "Skip"]);
        expect(card.recommended).toBe("Apply 3 cleanups");
      }
    } finally {
      running.stop();
    }
  });
});
