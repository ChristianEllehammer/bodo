import type {
  AgentPresence,
  CreatePostInput,
  NeedsYouItem,
  Post,
  T3NodeSummary,
} from "../shared/types";
import { normalizeRepo, type StoredT3Node } from "./db";

export interface ScopedListenerConfig {
  /** Scope identifier, e.g. "cag". Lowercase letters, numbers, and hyphens. */
  name: string;
  /** Local HTTP port to bind on (default bind is 127.0.0.1). */
  port: number;
  /** Optional bind address (default "127.0.0.1"). */
  hostname?: string;
  /** Optional tsnet node hostname (e.g. "bodo-cag") to join a separate tailnet. */
  tsnetName?: string;
  /** Optional public URL override. */
  url?: string;
  /** Allowed host short names (e.g. ["mbp-16", "mac-mini", "mos-linux"]). */
  hosts: string[];
  /** Allowed repo names (e.g. ["os", "cag", "ampry"]). */
  repos: string[];
}

export interface ScopeContext {
  readonly policy: ScopePolicy;
  boardUrl: string;
  readonly mcpUrl: string;
}

const SCOPE_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,31})?$/;

/** Normalizes a host or FQDN ("mac-mini.tail5017c4.ts.net") to its lowercase short label. */
export function normalizeScopeHost(host: string | null | undefined): string | null {
  const raw = host?.trim().toLowerCase();
  if (!raw) return null;
  const label = raw.split(".")[0]?.trim();
  return label || null;
}

/**
 * Fail-closed isolation policy for a secondary Bodo listener (e.g. `bodo-cag`).
 * Everything outside the configured host/repo boundary is denied by default.
 */
export class ScopePolicy {
  readonly name: string;
  readonly hosts: ReadonlySet<string>;
  readonly repos: ReadonlySet<string>;

  constructor(config: Pick<ScopedListenerConfig, "name" | "hosts" | "repos">) {
    const name = config.name.trim().toLowerCase();
    if (!SCOPE_NAME_RE.test(name)) {
      throw new Error(`Invalid scope name "${config.name}". Use lowercase letters, numbers, and hyphens.`);
    }
    this.name = name;
    this.hosts = new Set(
      (config.hosts ?? [])
        .map((h) => normalizeScopeHost(h))
        .filter((h): h is string => Boolean(h))
    );
    this.repos = new Set(
      (config.repos ?? [])
        .map((r) => normalizeRepo(r)?.toLowerCase() ?? null)
        .filter((r): r is string => Boolean(r))
    );
  }

  allowsHost(host: string | null | undefined): boolean {
    const label = normalizeScopeHost(host);
    return label !== null && this.hosts.has(label);
  }

  allowsRepo(repo: string | null | undefined): boolean {
    const norm = normalizeRepo(repo)?.toLowerCase();
    return Boolean(norm && this.repos.has(norm));
  }

  allowsNode(node: Pick<StoredT3Node, "host"> | Pick<T3NodeSummary, "host">): boolean {
    return this.allowsHost(node.host);
  }

  /**
   * Fail-closed post check:
   * - Posts stamped with a `scope` are visible ONLY to that exact scope.
   * - Unscoped posts (created on the primary board or pre-migration) are visible ONLY when
   *   their `host` is in `hosts` AND (if `repo` is set) their `repo` is in `repos`.
   */
  allowsPost(post: Pick<Post, "scope" | "host" | "repo">): boolean {
    if (post.scope) {
      return post.scope.trim().toLowerCase() === this.name;
    }
    if (!this.allowsHost(post.host)) return false;
    if (post.repo && !this.allowsRepo(post.repo)) return false;
    return true;
  }

  allowsPresence(presence: Pick<AgentPresence, "host" | "repo">, post?: Pick<Post, "scope" | "host" | "repo"> | null): boolean {
    if (post) return this.allowsPost(post);
    if (!this.allowsHost(presence.host)) return false;
    if (presence.repo && !this.allowsRepo(presence.repo)) return false;
    return true;
  }

  allowsNeedsYouItem(
    item: NeedsYouItem,
    lookupPost?: (postId: string) => Pick<Post, "scope" | "host" | "repo"> | null
  ): boolean {
    if (item.kind === "post") {
      const post = lookupPost?.(item.postId);
      if (post) return this.allowsPost(post);
      return this.allowsHost(item.host) && (!item.repo || this.allowsRepo(item.repo));
    }
    return this.allowsHost(item.host);
  }

  /**
   * Validates a post/ask payload arriving on a scoped listener.
   * Rejects any explicit disallowed `host` or `repo`, and rejects outbound webhook callbacks.
   */
  validatePostInput(input: CreatePostInput): string | null {
    if (input.callbackUrl || input.callbackSecret) {
      return "Webhook callbacks are not allowed on scoped listeners.";
    }
    if (input.host && !this.allowsHost(input.host)) {
      return `Host "${input.host}" is outside scope "${this.name}".`;
    }
    if (input.repo && !this.allowsRepo(input.repo)) {
      return `Repo "${input.repo}" is outside scope "${this.name}".`;
    }
    return null;
  }

  /**
   * Validates a `relayUrl` submitted to `/api/nodes/sync` on a scoped listener.
   * Prevents SSRF against localhost, the primary hub, or hosts outside this scope.
   */
  validateRelayUrl(relayUrl: string | null | undefined): string | null {
    if (!relayUrl) return null;
    let parsed: URL;
    try {
      parsed = new URL(relayUrl);
    } catch {
      return "Invalid relayUrl.";
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "relayUrl must use http or https.";
    }
    const hostname = parsed.hostname.toLowerCase();
    if (
      hostname === "localhost" ||
      hostname.startsWith("127.") ||
      hostname === "::1" ||
      hostname.startsWith("[") ||
      /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)
    ) {
      return `relayUrl host "${hostname}" is not allowed on scoped listeners.`;
    }
    if (!this.allowsHost(hostname)) {
      return `relayUrl host "${hostname}" is outside scope "${this.name}".`;
    }
    return null;
  }
}

export function createScopeContext(config: ScopedListenerConfig, initialBoardUrl: string): ScopeContext {
  const policy = new ScopePolicy(config);
  let currentUrl = initialBoardUrl.replace(/\/$/, "");
  return {
    policy,
    get boardUrl() {
      return currentUrl;
    },
    set boardUrl(next: string) {
      const normalized = next.replace(/\/$/, "");
      if (normalized) currentUrl = normalized;
    },
    get mcpUrl() {
      return `${currentUrl}/mcp`;
    },
  };
}
