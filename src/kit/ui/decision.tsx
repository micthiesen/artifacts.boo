import * as React from "react";
import { ErrorBoundary } from "./error.tsx";
import { Skeleton } from "./primitives.tsx";

const DecisionImpl = React.lazy(() => import("./decision-impl.tsx"));

export type DecisionOption = string | { value: string; label?: string; detail?: string };

export type DecisionProps = {
  /** Names the shared answer, `decide/<id>`: letters, digits, - _ and . only. */
  id: string;
  question: React.ReactNode;
  options: DecisionOption[];
  /** The value of the option you recommend; it's marked "Recommended". */
  recommended?: string;
  /** Only these emails may decide; everyone else sees who it's waiting for. */
  deciders?: string[];
  description?: React.ReactNode;
  /**
   * An answer its decider gave somewhere else (in conversation with the agent), written down by the page's author:
   * the option's value, who decided, and the day (`2026-12-18`). It shows as decided and says it was recorded,
   * not answered here. An answer on the page replaces it.
   */
  decided?: { choice: string; by: string; on: string; note?: string };
  className?: string;
};

/**
 * A question answered on the page, which remembers the answer: one shared `{ choice, note?, by, at, version }`
 * at `decide/<id>`, stamped by the server. Anyone who can edit may decide or change it (the page asks first),
 * or only `deciders`. Agents read the answer; only people make it. `decided` writes down an answer given elsewhere,
 * unsigned and labelled so.
 */
export function Decision(props: DecisionProps) {
  return (
    <ErrorBoundary label="Decision">
      <React.Suspense fallback={<Skeleton className="my-6 h-56" />}>
        <DecisionImpl {...props} />
      </React.Suspense>
    </ErrorBoundary>
  );
}
