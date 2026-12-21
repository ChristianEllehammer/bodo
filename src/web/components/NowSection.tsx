import React, { useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { cn } from "cn";
import { RexTarget } from "./RexTarget";
import type { AgentPresence, T3Thread } from "../../shared/types";
import { errorText, t3Action } from "../api";
import { useDrafts, useNewestFirst } from "../hooks";
import {
  ago,
  extractMessagesFromShow,
  isActiveT3Status,
  isFailedT3Status,
  t3LinkProps,
  timeAgo,
  type ThreadMessage,
} from "../utils";
import { useAnimateLayout } from "./BoardMotion";
import { AgentIcon, Meta, ProjectIcon, withIcon } from "./Icons";
import { Markdown, plainText } from "./Markdown";
import { ReplyForm } from "./ReplyForm";
import { RowAside, RowDivider, RowUnder, listClass, rowClass, type RowStatus } from "./Row";
import { Button } from "./ui/button";
// The bare panel opens at full size; BoardMotion animates what that moves
import { CollapsiblePanel } from "@ui-sdk/react/collapsible";
import { Collapsible, CollapsibleTrigger } from "./ui/collapsible";

interface NowSectionProps {
  t3Threads: T3Thread[];
  agents: AgentPresence[];
  multiHost: boolean;
  repoFilter: string | null;
  onRefresh: () => void;
}

interface ThreadDetail {
  loading: boolean;
  messages: ThreadMessage[];
  error?: string;
}

type Row =
  | { key: string; kind: "agent"; agent: AgentPresence }
  | { key: string; kind: "thread"; thread: T3Thread };

const MAX_ACTIVE = 8;

const updatedAt = (r: Row) => (r.kind === "agent" ? r.agent.updatedAt : r.thread.updatedAt);
export const agentMotionId = (a: Pick<AgentPresence, "key">) => `a:${a.key}`;
export const threadMotionId = (t: T3Thread) => `t:${threadKey(t)}`;
const threadKey = (t: T3Thread) => `${t.host}:${t.id}`;
const isLive = (t: T3Thread) => isActiveT3Status(t.runStatus) || t.pendingRequests.length > 0;
const isFailed = (t: T3Thread) => isFailedT3Status(t.runStatus) && !isLive(t);
const isFailedRow = (r: Row) => r.kind === "thread" && isFailed(r.thread);
/** A thread named for the work ("Fix webhook retry backoff…"), not for the agent ("bodo orchestrator"). */
const namedForTask = (title: string) =>
  title.trim().split(/\s+/).length >= 5 && !/orchestrator|agent|monitor|worker|reviewer/i.test(title);
/** Cron/system instructions shouldn't leak verbatim as a human task title. */
const looksLikePrompt = (text: string) =>
  /^(run one\b|you are\b|strictly\b|act as\b|do not\b|<system)/i.test(text.trim()) ||
  /strictly read-only/i.test(text);
const sideBranch = (b: string | null) => (b && b !== "main" && b !== "master" ? b : null);

/** Running goes without saying in a list of active agents. */
function threadStatus(t: T3Thread): RowStatus | null {
  if (t.runStatus === "waiting" || t.pendingRequests.length > 0) {
    return { tone: "warn", label: "Waiting" };
  }
  if (isActiveT3Status(t.runStatus)) return null;
  if (isFailedT3Status(t.runStatus)) return { tone: "danger", label: "Failed" };
  return { tone: "neutral", label: t.runStatus === "completed" ? "Finished" : t.runStatus === "idle" ? "Idle" : `${t.runStatus[0]!.toUpperCase()}${t.runStatus.slice(1)}` };
}

export function NowSection({
  t3Threads,
  agents,
  multiHost,
  repoFilter,
  onRefresh,
}: NowSectionProps) {
  const animateLayout = useAnimateLayout();
  const [showAll, setShowAll] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, ThreadDetail>>({});
  const [drafts, setDraft] = useDrafts("bodo:drafts:now");
  const [sending, setSending] = useState<Record<string, boolean>>({});
  const [sendError, setSendError] = useState<Record<string, string>>({});
  const [sendNotice, setSendNotice] = useState<Record<string, string>>({});

  const topLevel = t3Threads.filter((t) => !t.isSubagent);
  const toRow = (t: T3Thread): Row => ({ key: threadKey(t), kind: "thread", thread: t });

  // Whatever just started or failed is on top
  const scope = repoFilter ?? "";
  const current = useNewestFirst<Row>(
    [
      ...agents.map<Row>((a) => ({ key: a.key, kind: "agent", agent: a })),
      ...topLevel.filter((t) => isLive(t) || isFailed(t)).map(toRow),
    ].sort((a, b) => updatedAt(b).localeCompare(updatedAt(a))),
    (r) => (isFailedRow(r) ? `failed:${r.key}` : r.key),
    scope
  );
  // Failed runs have stopped, so they get their own list above the active ones
  const failedRows = current.filter(isFailedRow);
  const active = current.filter((r) => !isFailedRow(r));
  const rows = showAll ? active : active.slice(0, MAX_ACTIVE);
  const hiddenCount = active.length - rows.length;

  async function loadThreadMessages(t: T3Thread) {
    const key = threadKey(t);
    setDetails((d) => ({ ...d, [key]: { loading: true, messages: d[key]?.messages || [] } }));
    try {
      const output = await t3Action(
        { host: t.host, action: "show", threadId: t.id },
        "Could not load thread"
      );
      animateLayout(() =>
        setDetails((d) => ({
          ...d,
          [key]: { loading: false, messages: extractMessagesFromShow(output) },
        }))
      );
    } catch (err) {
      animateLayout(() =>
        setDetails((d) => ({
          ...d,
          [key]: { loading: false, messages: [], error: errorText(err) },
        }))
      );
    }
  }

  async function sendToThread(t: T3Thread) {
    const key = threadKey(t);
    const msg = (drafts[key] || "").trim();
    if (!msg) return;
    setSending((s) => ({ ...s, [key]: true }));
    setSendError((e) => ({ ...e, [key]: "" }));
    try {
      await t3Action(
        { host: t.host, action: "send", threadId: t.id, message: msg },
        "Failed to send"
      );
      setDraft(key, "");
      setDetails((d) => ({
        ...d,
        [key]: {
          loading: false,
          messages: [...(d[key]?.messages || []), { role: "user", text: msg }],
        },
      }));
      setSendNotice((n) => ({ ...n, [key]: "Sent to T3." }));
      setTimeout(() => animateLayout(() => setSendNotice((n) => ({ ...n, [key]: "" }))), 2500);
      onRefresh();
      void loadThreadMessages(t);
    } catch (err) {
      setSendError((e) => ({ ...e, [key]: errorText(err) }));
    } finally {
      setSending((s) => ({ ...s, [key]: false }));
    }
  }

  function renderRow({
    key,
    motionId,
    status,
    project,
    title,
    meta,
    detail,
    updatedAt,
    pr,
    onOpen,
    children,
  }: {
    key: string;
    motionId: string;
    status: RowStatus | null;
    project: string | null;
    title: string;
    meta: Array<React.ReactNode | null | undefined | false>;
    detail?: string | null;
    updatedAt: string;
    pr?: { number: number; url: string };
    onOpen?: () => void;
    children: React.ReactNode;
  }) {
    const isExpanded = expandedId === key;
    return (
      <Collapsible
        key={key}
        data-motion={motionId}
        data-highlight=""
        data-nav-item=""
        tabIndex={-1}
        open={isExpanded}
        onOpenChange={(next) => {
          animateLayout(() => setExpandedId(next ? key : null));
          if (next) onOpen?.();
        }}
        className={rowClass}
      >
        <div className="relative grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 px-3 py-2.5">
          {/* The trigger's ::after covers the row; links sit above it. */}
          <CollapsibleTrigger
            data-toggle=""
            className="min-w-0 text-left text-[15px] leading-[22px] font-medium text-foreground outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
          >
            <span
              className={cn("block", isExpanded ? "wrap-anywhere" : "truncate")}
              title={isExpanded ? undefined : title}
            >
              {title}
            </span>
          </CollapsibleTrigger>
          <RowAside status={status} project={isExpanded ? null : project} time={timeAgo(updatedAt)} />
          {isExpanded ? (
            <div className="col-span-2 flex min-w-0 flex-wrap items-center gap-x-3 text-[13px] leading-5 text-muted-foreground">
              <Meta parts={[...meta, detail]} />
              {pr && (
                <a
                  href={pr.url}
                  target="_blank"
                  rel="noreferrer"
                  className="relative z-1 shrink-0 rounded-sm text-foreground underline decoration-foreground/25 underline-offset-2 outline-none after:absolute after:-inset-x-1 after:-inset-y-1.5 hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:after:-inset-y-3"
                >
                  #{pr.number}
                </a>
              )}
            </div>
          ) : (
            <RowUnder status={status} project={project} />
          )}
        </div>
        {isExpanded && (
          <CollapsiblePanel>
            <div className="flex flex-col gap-3 px-3 pt-2 pb-3">{children}</div>
          </CollapsiblePanel>
        )}
      </Collapsible>
    );
  }

  function renderAgent(a: AgentPresence) {
    // Answered posts leave Needs You but the agent hasn't reported back yet.
    const working = a.state === "working" && !a.quiet;
    return renderRow({
      key: a.key,
      motionId: agentMotionId(a),
      status: working ? null : { tone: "neutral", label: a.quiet ? "Quiet" : "Answered" },
      project: repoFilter ? null : a.repo,
      title: plainText(a.message),
      meta: [
        !repoFilter && a.repo && withIcon(<ProjectIcon name={a.repo} />, a.repo),
        withIcon(<AgentIcon agent={a.agent} provider={a.provider} />, a.agent),
        a.rexBlock && "Rex",
        sideBranch(a.branch),
        !a.rexBlock && multiHost && a.host,
      ],
      updatedAt: a.updatedAt,
      children: (
        <>
          <RexTarget target={a} />
          <Markdown text={a.message} className="text-[15px] leading-normal text-foreground text-pretty" />
          <p className="text-[13px] text-muted-foreground">
            {[a.repo, a.agent, a.branch, !a.rexBlock && a.host].filter(Boolean).join(", ")}
          </p>
        </>
      ),
    });
  }

  function renderThread(t: T3Thread) {
    const key = threadKey(t);
    const detail = details[key];
    // In the Failed list the heading already says it
    const status = isFailed(t) ? null : threadStatus(t);
    // What it is doing: the thread's name if it names the work, else its latest update or what
    // it was asked. Then the thread's name says who.
    const askText = t.latestAsk ? plainText(t.latestAsk) : null;
    const task = namedForTask(t.title)
      ? null
      : t.post
        ? plainText(t.post.message)
        : askText && !looksLikePrompt(askText)
          ? askText
          : null;
    return renderRow({
      key,
      motionId: threadMotionId(t),
      status,
      project: repoFilter ? null : t.projectTitle,
      title: task ?? t.title,
      meta: [
        !repoFilter && withIcon(<ProjectIcon name={t.projectTitle} />, t.projectTitle),
        withIcon(
          <AgentIcon agent={t.post?.agent ?? t.provider} provider={t.provider} />,
          task ? t.title : (t.post?.agent ?? t.provider)
        ),
        t.post?.repo &&
          t.post.repo.toLowerCase() !== t.projectTitle.toLowerCase() &&
          withIcon(<ProjectIcon name={t.post.repo} />, t.post.repo),
        sideBranch(t.post?.branch ?? null),
        !!t.subagentCount && `${t.subagentCount} subagent${t.subagentCount === 1 ? "" : "s"}`,
      ],
      detail: !t.post && t.latestMessage ? plainText(t.latestMessage) : null,
      updatedAt: t.updatedAt,
      pr: t.pullRequests[0],
      onOpen: () => void loadThreadMessages(t),
      children: (
        <>
          {t.post && (
            <div>
              <div className="text-[13px] text-muted-foreground">
                {`${t.post.agent} posted ${ago(t.post.updatedAt)}`}
              </div>
              <Markdown text={t.post.message} className="text-[15px] leading-normal text-foreground text-pretty" />
            </div>
          )}
          {detail?.loading && detail.messages.length === 0 && (
            <p className="text-[15px] text-muted-foreground">
              {t.latestMessage || "Loading messages…"}
            </p>
          )}
          {detail?.error && (
            <p className="text-xs text-destructive" role="alert">
              {detail.error}
            </p>
          )}
          {detail && !detail.loading && !detail.error && detail.messages.length === 0 && (
            <p className="text-[15px] text-muted-foreground">No recent messages.</p>
          )}
          {detail && detail.messages.length > 0 && (
            <div className="flex max-h-80 flex-col gap-3 overflow-y-auto overscroll-contain">
              {detail.messages.map((m, idx) => (
                <div key={idx}>
                  <div className="text-[13px] text-muted-foreground">
                    {m.role === "user" ? "You" : m.role === "assistant" ? t.provider : m.role}
                  </div>
                  <Markdown text={m.text} className="text-[15px] leading-normal text-foreground" />
                </div>
              ))}
            </div>
          )}
          <ReplyForm
            label={`Message T3 thread ${t.title}`}
            placeholder="Send a message…"
            className="bg-card"
            value={drafts[key] || ""}
            onChange={(v) => setDraft(key, v)}
            onSend={() => void sendToThread(t)}
            busy={sending[key]}
            error={sendError[key]}
            notice={sendNotice[key]}
          />
          <div className="flex min-h-7 items-center justify-between gap-2">
            <span className="min-w-0 text-[13px] wrap-anywhere text-muted-foreground">
              {[t.projectTitle, t.branch, t.host]
                .filter(Boolean)
                .join(", ")}
            </span>
            {t.t3Url && (
              <Button
                variant="ghost"
                size="xs"
                render={<a {...t3LinkProps(t.t3Url)} />}
              >
                Open T3
                <ArrowUpRight data-icon="inline-end" className="size-3.5" />
              </Button>
            )}
          </div>
        </>
      ),
    });
  }

  const renderRows = (list: Row[]) => (
    <div className={listClass}>
      {list.map((r, idx) => (
        <React.Fragment key={r.key}>
          {idx > 0 && <RowDivider />}
          {r.kind === "agent" ? renderAgent(r.agent) : renderThread(r.thread)}
        </React.Fragment>
      ))}
    </div>
  );
  const headingClass = "mb-0.5 scroll-mt-16 text-[13px] font-medium text-muted-foreground";

  // The headline already says when nobody is working
  if (failedRows.length === 0 && rows.length === 0) return null;

  return (
    <>
      {failedRows.length > 0 && (
        <section className="mb-8" aria-labelledby="failed">
          <h2 id="failed" data-motion="h:failed" className={cn(headingClass, "text-destructive")}>
            Failed
          </h2>
          {renderRows(failedRows)}
        </section>
      )}
      {rows.length > 0 && (
        <section className="mb-8" aria-labelledby="in-progress">
          <h2 id="in-progress" data-motion="h:in-progress" className={headingClass}>
            Active agents
          </h2>
          {renderRows(rows)}
          {(hiddenCount > 0 || showAll) && (
            <Button
              variant="ghost"
              size="sm"
              data-motion="more-agents"
              className="mt-1 -ml-2.5 text-muted-foreground"
              onClick={() => animateLayout(() => setShowAll((v) => !v))}
            >
              {showAll ? "Show fewer" : `Show ${hiddenCount} more`}
            </Button>
          )}
        </section>
      )}
    </>
  );
}
