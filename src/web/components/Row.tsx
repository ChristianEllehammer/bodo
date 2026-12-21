import React from "react";
import { cn } from "cn";

/** Rows sit on the page itself; the list reaches past its edges so a hover has room around the text. */
export const listClass = "-mx-3";

export const rowClass =
  "relative scroll-my-4 rounded-lg bg-background transition-colors duration-(--duration-state) ease-(--easing-state) outline-none focus-visible:ring-2 focus-visible:ring-ring data-closed:hover:bg-(--row-hover) data-closed:active:bg-(--row-hover)";

/** A word on a closed row. Color is kept for what needs the human. */
export interface RowStatus {
  label: string;
  tone: "neutral" | "warn" | "danger";
}

const toneClass: Record<RowStatus["tone"], string> = {
  neutral: "",
  warn: "font-medium text-warning",
  danger: "font-medium text-destructive",
};

export function RowDivider({ inset }: { inset?: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={cn("pointer-events-none mr-3 h-px origin-top scale-y-(--hairline-scale) bg-border", inset ? "ml-10" : "ml-3")}
    />
  );
}

function StatusAndProject({ status, project }: { status?: RowStatus | null; project?: string | null }) {
  return (
    <>
      {status && <span className={cn("shrink-0", toneClass[status.tone])}>{status.label}</span>}
      {project && <span className="max-w-36 min-w-0 truncate">{project}</span>}
    </>
  );
}

/** Right of the title: how long ago, with the project beside it where there is room. */
export function RowAside({
  status,
  project,
  time,
  isNew,
}: {
  status?: RowStatus | null;
  project?: string | null;
  time: string;
  isNew?: boolean;
}) {
  return (
    <span className="flex select-none items-center gap-3 self-start text-[13px] leading-[22px] text-muted-foreground tabular-nums">
      <span className="flex min-w-0 items-center gap-3 max-sm:hidden">
        <StatusAndProject status={status} project={project} />
      </span>
      {/* Wide enough for any age, so the title never rewraps as it ticks */}
      <span className={cn("min-w-7 text-right", isNew && "font-medium text-foreground")}>
        {isNew && <span className="sr-only">New, </span>}
        {time}
      </span>
    </span>
  );
}

/** Under the title on a phone, where the project does not fit beside it. */
export function RowUnder({ status, project }: { status?: RowStatus | null; project?: string | null }) {
  if (!status && !project) return null;
  return (
    <span className="flex min-w-0 items-center gap-2 text-[13px] leading-5 text-muted-foreground sm:hidden">
      <StatusAndProject status={status} project={project} />
    </span>
  );
}
