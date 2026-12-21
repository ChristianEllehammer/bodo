import React, { useState } from "react";
import {
  ArrowUpRight,
  Check,
  CornerDownRight,
  MessageCircleQuestion,
  MessageSquare,
  Play,
} from "lucide-react";
import { cn } from "cn";
import { RexTarget } from "./RexTarget";
import type { Post } from "../../shared/types";
import { errorText, nudge, replyToPost } from "../api";
import { foldIntoDone, groupRepeats } from "../fold";
import { useDrafts } from "../hooks";
import { ago, dayLabel, linkLabel, timeAgo } from "../utils";
import { useAnimateLayout } from "./BoardMotion";
import { AgentIcon, Meta, ProjectIcon, withIcon } from "./Icons";
import { ClampedMarkdown, Markdown } from "./Markdown";
import { Gallery } from "./Gallery";
import { ReplyForm } from "./ReplyForm";
import { RowAside, RowDivider, RowUnder, listClass, rowClass, type RowStatus } from "./Row";
import { Button } from "./ui/button";
// The bare panel opens at full size; BoardMotion animates what that moves
import { CollapsiblePanel } from "@ui-sdk/react/collapsible";
import { Collapsible, CollapsibleTrigger } from "./ui/collapsible";

interface StreamSectionProps {
  posts: Post[];
  /** Posts whose agent is still shown as working. In progress shows those. */
  activePostIds: ReadonlySet<string>;
  repoFilter: string | null;
  searchQuery?: string;
  hasOtherItems?: boolean;
  seenBefore?: number | null;
  onMarkSeen?: () => void;
  onRefresh: () => void;
}

/** Shown before the full list is asked for. */
const RECENT = 5;
const PAGE = 20;

/** Long enough for a working agent to check in. After a day, sending it on would only confuse. */
function notPickedUp(p: Post): boolean {
  if (p.pickup !== "waiting" || p.nudgedAt || !p.resolvedAt) return false;
  const minutes = (Date.now() - Date.parse(p.resolvedAt)) / 60_000;
  return (minutes >= 15 || p.deliveryFailed === true) && minutes < 24 * 60;
}

/** What a post is, in a word. Only a word with color shows before the row is opened. */
function postState(p: Post): RowStatus {
  const plain = (label: string): RowStatus => ({ label, tone: "neutral" });
  if (p.state === "done") return plain("Done");
  if (p.state === "todo" && p.resolvedAt) return plain("Task done");
  if (p.state === "working") return plain("Progress");
  if (p.state === "note") return plain("Note");
  if (p.resolvedAt && p.replies.length === 0) {
    if (p.resolvedBy === "expired") return plain("Expired");
    if (p.resolvedBy?.startsWith("replaced by ")) return plain("Replaced");
  }
  if (p.resolvedAt) {
    if (notPickedUp(p)) return { label: "Not delivered", tone: "warn" };
    return plain(p.replies.length > 0 ? "Answered" : "Dismissed");
  }
  return p.state === "blocked"
    ? { label: "Blocked", tone: "danger" }
    : { label: "Needs you", tone: "warn" };
}

export function StreamSection({
  posts,
  activePostIds,
  repoFilter,
  searchQuery,
  hasOtherItems = false,
  seenBefore,
  onMarkSeen,
  onRefresh,
}: StreamSectionProps) {
  const animateLayout = useAnimateLayout();
  const [openId, setOpenId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [visible, setVisible] = useState(PAGE);
  const [drafts, setDraft] = useDrafts("bodo:drafts:stream");
  const [busyId, setBusyId] = useState<string | null>(null);
  /** Nudged rows stay put, rather than leaving as you tap. */
  const [nudged, setNudged] = useState<string[]>([]);
  const [nudgingId, setNudgingId] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<"all" | "done" | "answered" | "progress" | "notes">("all");

  // Your answer went nowhere yet, so it stays in sight however old the question is
  const stuck = posts.filter((p) => notPickedUp(p) || (p.pickup === "waiting" && nudged.includes(p.id)));

  // A row you opened or are writing in doesn't disappear under you
  const held = (p: Post) => p.id === openId || Boolean(drafts[p.id]?.trim());
  const folded = foldIntoDone(
    posts.filter((p) => !stuck.includes(p) && !(p.state === "working" && activePostIds.has(p.id))),
    held
  );
  const { partsBy } = folded;
  const grouped = groupRepeats(folded.rows, held);
  const { earlierBy } = grouped;
  const isDoneRow = (p: Post) => p.state === "done" || (p.state === "todo" && p.resolvedAt !== null);
  const isAnsweredRow = (p: Post) =>
    (p.state === "needs-you" || p.state === "blocked") && p.resolvedAt !== null;
  const isProgressRow = (p: Post) => p.state === "working";
  const isNoteRow = (p: Post) => p.state === "note";

  const doneRows = grouped.rows.filter(isDoneRow);
  const answeredRows = grouped.rows.filter(isAnsweredRow);
  const progressRows = grouped.rows.filter(isProgressRow);
  const noteRows = grouped.rows.filter(isNoteRow);

  const filterOptions: Array<{
    id: "all" | "done" | "answered" | "progress" | "notes";
    label: string;
  }> = [
    { id: "all", label: "All" },
    ...(doneRows.length > 0 && doneRows.length < grouped.rows.length
      ? [{ id: "done" as const, label: "Done" }]
      : []),
    ...(answeredRows.length > 0 && answeredRows.length < grouped.rows.length
      ? [{ id: "answered" as const, label: "Answered" }]
      : []),
    ...(progressRows.length > 0 && progressRows.length < grouped.rows.length
      ? [{ id: "progress" as const, label: "Progress" }]
      : []),
    ...(noteRows.length > 0 && noteRows.length < grouped.rows.length
      ? [{ id: "notes" as const, label: "Notes" }]
      : []),
  ];
  const activeFilter = filterOptions.some((o) => o.id === filter) ? filter : "all";
  // A search looks through everything
  const full = showAll || Boolean(searchQuery?.trim());
  const rows =
    !full
      ? grouped.rows
      : activeFilter === "done"
      ? doneRows
      : activeFilter === "answered"
        ? answeredRows
        : activeFilter === "progress"
          ? progressRows
          : activeFilter === "notes"
            ? noteRows
            : grouped.rows;

  const isNewPost = (p: Post) => seenBefore != null && Date.parse(p.createdAt) > seenBefore;
  const newCount = rows.filter(isNewPost).length;

  const days: Array<{ label: string; posts: Post[] }> = [];
  for (const p of rows.slice(0, full ? visible : RECENT)) {
    // Five rows need no headings; their ages say enough
    const label = full ? dayLabel(p.createdAt) : "";
    const last = days.at(-1);
    if (last?.label === label) last.posts.push(p);
    else days.push({ label, posts: [p] });
  }

  async function sendReply({ id: postId, state }: Post) {
    const text = (drafts[postId] || "").trim();
    if (!text) return;
    setBusyId(postId);
    setErrors((e) => ({ ...e, [postId]: "" }));
    try {
      // Whatever you add to a question is an answer its agent should get
      await replyToPost(postId, text, state === "needs-you" || state === "blocked");
      setDraft(postId, "");
      setOpenId(null);
      onRefresh();
    } catch (err) {
      setErrors((e) => ({ ...e, [postId]: errorText(err) }));
    } finally {
      setBusyId(null);
    }
  }

  async function sendNudge(postId: string) {
    setNudgingId(postId);
    setErrors((e) => ({ ...e, [`nudge:${postId}`]: "" }));
    try {
      await nudge(postId);
      setNudged((ids) => [...ids, postId]);
      onRefresh();
    } catch (err) {
      setErrors((e) => ({ ...e, [`nudge:${postId}`]: errorText(err) }));
    } finally {
      setNudgingId(null);
    }
  }

  function renderPost(p: Post, highlightNew = false) {
    const state = postState(p);
    const { label } = state;
    const shownState = state.tone === "neutral" ? null : state;
    const project = repoFilter ? null : p.repo;
    const open = openId === p.id;
    const isNew = highlightNew && isNewPost(p);
    const parts = open ? partsBy.get(p.id) : undefined;
    const earlier = earlierBy.get(p.id) ?? [];
    const toggle = (next: boolean) => animateLayout(() => setOpenId(next ? p.id : null));
    const when = new Date(p.createdAt).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
    const meta = [
      project && withIcon(<ProjectIcon name={project} />, project),
      withIcon(<AgentIcon agent={p.agent} provider={p.provider} />, p.agent),
      p.to && `for ${p.to}`,
      p.topic,
      p.branch,
      p.host,
      when,
      p.touches.length > 0 && `changing ${p.touches.join(", ")}`,
    ];

    return (
      <Collapsible
        key={p.id}
        data-motion={`p:${p.id}`}
        data-nav-item=""
        tabIndex={-1}
        open={open}
        onOpenChange={toggle}
        className={rowClass}
      >
        <div className="relative grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 px-3 py-2.5">
          {/* Covers the row; links, and text once it is open, sit above it */}
          <CollapsibleTrigger
            data-toggle=""
            className="absolute inset-0 rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <span className="sr-only">{`${label}: ${p.agent}${p.repo ? `, ${p.repo}` : ""}`}</span>
          </CollapsibleTrigger>
          <div
            className={cn(
              "min-w-0",
              // Open, the text can be selected with a mouse; a tap anywhere but a link closes it
              open
                ? "relative pointer-coarse:pointer-events-none pointer-coarse:[&_a]:pointer-events-auto"
                : "pointer-events-none relative [&_a]:pointer-events-auto"
            )}
          >
            <ClampedMarkdown
              text={p.message}
              details={p.details}
              open={open}
              lines={1}
              className={cn(
                "text-[15px] leading-[22px] text-pretty",
                p.state === "working" && !open ? "text-muted-foreground" : "text-foreground"
              )}
            />
            {open && <Gallery images={p.images} className="mt-2" />}
            {open && p.actionUrl && (
              <Button
                variant="outline"
                size="xs"
                className="pointer-events-auto mt-2"
                render={<a href={p.actionUrl} target="_blank" rel="noreferrer" />}
              >
                {linkLabel(p.actionUrl)}
                <ArrowUpRight data-icon="inline-end" className="size-3.5" />
              </Button>
            )}
            {open && p.replies.map((r) => (
              <div key={r.id} className="mt-0.5 flex gap-1.5 text-[15px] leading-[22px]">
                <CornerDownRight
                  aria-hidden="true"
                  className="mt-1 size-3.5 shrink-0 text-muted-foreground"
                />
                <span className="max-w-[40%] shrink-0 truncate text-muted-foreground" title={r.author}>
                  {r.author}
                </span>
                <ClampedMarkdown text={r.message} open={open} className="min-w-0 text-foreground" />
              </div>
            ))}
            {open &&
              earlier.map((e) => (
                <div key={e.id} className="mt-1.5 flex gap-1.5 text-[15px] leading-[22px] text-muted-foreground">
                  <Check aria-hidden="true" className="mt-1 size-3.5 shrink-0" />
                  <Markdown text={e.message} className="min-w-0 flex-1" />
                  <span className="shrink-0 text-[13px] tabular-nums">{timeAgo(e.createdAt)}</span>
                </div>
              ))}
            {/* The task's own history, newest first: not more work under way */}
            {parts?.map((s) => {
              const PartIcon = s.state === "working" ? Play : s.state === "note" ? MessageSquare : MessageCircleQuestion;
              const verb = s.state === "working" ? "Started" : s.state === "note" ? "Note" : "Asked";
              return (
                <div key={s.id} className="mt-2 text-[15px] leading-[22px] text-muted-foreground">
                  <div className="flex items-center gap-1.5 text-[13px] leading-5">
                    <PartIcon aria-hidden="true" className="size-3 shrink-0" />
                    <span>{`${verb} ${ago(s.createdAt)}`}</span>
                  </div>
                  <div className="pl-[18px]">
                    <Markdown text={s.message} className="min-w-0" />
                    <Gallery images={s.images} className="my-1.5" />
                    {s.replies.map((r) => (
                      <div key={r.id} className="mt-0.5 flex gap-1.5">
                        <CornerDownRight aria-hidden="true" className="mt-1 size-3.5 shrink-0" />
                        <span className="max-w-[40%] shrink-0 truncate" title={r.author}>
                          {r.author}
                        </span>
                        <Markdown text={r.message} className="min-w-0 text-foreground" />
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="pointer-events-none relative">
            <RowAside
              status={shownState}
              project={open ? null : project}
              time={timeAgo(p.createdAt)}
              isNew={isNew}
            />
          </div>
          {open ? (
            <div className="pointer-events-none relative col-span-2 mt-1 flex min-w-0 flex-wrap items-center gap-x-3 text-[13px] leading-5 text-muted-foreground">
              <Meta parts={[label, ...meta]} />
            </div>
          ) : (
            <div className="pointer-events-none relative">
              <RowUnder status={shownState} project={project} />
            </div>
          )}
          {p.canNudge && notPickedUp(p) && (
            <Button
              variant="outline"
              size="xs"
              className="relative col-start-1 mt-1.5 justify-self-start"
              disabled={nudgingId === p.id}
              onClick={() => void sendNudge(p.id)}
            >
              Nudge
              <span className="sr-only"> {p.agent}</span>
            </Button>
          )}
          {errors[`nudge:${p.id}`] && (
            <p role="alert" className="relative col-span-2 text-[13px] text-destructive">
              {errors[`nudge:${p.id}`]}
            </p>
          )}
        </div>
        {open && (
          <CollapsiblePanel>
            <div className="px-3 pt-1 pb-3">
              {p.rexBlock && <div className="mb-2"><RexTarget target={p} /></div>}
              <ReplyForm
                label={`Reply to ${p.agent}`}
                placeholder={`Reply to ${p.agent}…`}
                className="bg-card"
                value={drafts[p.id] || ""}
                onChange={(v) => setDraft(p.id, v)}
                onSend={() => void sendReply(p)}
                busy={busyId === p.id}
                error={errors[p.id]}
              />
            </div>
          </CollapsiblePanel>
        )}
      </Collapsible>
    );
  }

  if (posts.length === 0 && !searchQuery?.trim() && hasOtherItems) return null;

  return (
    <section className="mb-8">
      {posts.length === 0 ? (
        <p data-motion="no-updates" className="text-[15px] text-muted-foreground">
          {searchQuery?.trim()
            ? `No matches for “${searchQuery.trim()}”.`
            : repoFilter
              ? `No activity for ${repoFilter} yet.`
              : "No activity yet."}
        </p>
      ) : (
        <>
          {stuck.length > 0 && (
            <div className="mb-8">
              <h2 data-motion="h:not-picked-up" className="mb-0.5 text-[13px] font-medium text-muted-foreground">
                Answers not delivered
              </h2>
              <div className={listClass}>
                {stuck.map((p, idx) => (
                  <React.Fragment key={p.id}>
                    {idx > 0 && <RowDivider />}
                    {renderPost(p)}
                  </React.Fragment>
                ))}
              </div>
            </div>
          )}
          <div className="mb-0.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2
                id="updates"
                data-motion="h:done"
                className="scroll-mt-16 text-[13px] font-medium text-muted-foreground"
              >
                Activity
              </h2>
              {newCount > 0 && onMarkSeen && (
                <Button
                  variant="ghost"
                  size="xs"
                  className="-ml-1 text-muted-foreground"
                  onClick={onMarkSeen}
                >
                  Mark read
                </Button>
              )}
            </div>
            {full && filterOptions.length > 1 && (
              <div
                role="tablist"
                aria-label="Filter activity"
                className="inline-flex items-center rounded-full bg-muted/80 p-0.5 text-[12px] select-none"
              >
                {filterOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={activeFilter === opt.id}
                    onClick={() => animateLayout(() => setFilter(opt.id))}
                    className={cn(
                      "cursor-pointer rounded-full px-2 py-0.5 font-medium transition-[background-color,color] duration-(--duration-state) ease-(--easing-state) outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      activeFilter === opt.id
                        ? "bg-card text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          {rows.length === 0 && (
            <p data-motion="no-done" className="text-[15px] text-muted-foreground">
              No activity yet.
            </p>
          )}
          {days.map((day, i) => (
            <div key={day.label} className={cn(i > 0 && "mt-4")}>
              {/* Today goes without saying */}
              {day.label && !(i === 0 && day.label === "Today") && (
                <h3
                  data-motion={`d:${day.label}`}
                  className="mb-0.5 text-[12px] font-medium text-muted-foreground/80"
                >
                  {day.label}
                </h3>
              )}
              <div className={listClass}>
                {day.posts.map((p, idx) => (
                  <React.Fragment key={p.id}>
                    {idx > 0 && <RowDivider />}
                    {renderPost(p, true)}
                  </React.Fragment>
                ))}
              </div>
            </div>
          ))}
          {full && rows.length > visible && (
            <Button
              variant="ghost"
              size="sm"
              data-motion="more-updates"
              className="mt-1 -ml-2.5 flex text-muted-foreground"
              onClick={() => animateLayout(() => setVisible((v) => v + PAGE))}
            >
              Show older
            </Button>
          )}
          {(full ? showAll : rows.length > RECENT) && (
            <Button
              variant="ghost"
              size="sm"
              data-motion="all-updates"
              className="mt-1 -ml-2.5 flex text-muted-foreground"
              onClick={() =>
                animateLayout(() => {
                  setShowAll(!showAll);
                  setVisible(PAGE);
                  setFilter("all");
                })
              }
            >
              {showAll ? "Show fewer" : "Show all activity"}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
