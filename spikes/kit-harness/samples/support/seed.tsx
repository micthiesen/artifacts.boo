// What the service writes to a request's page (the harness has no service): a released fix waiting for the
// reporter's answer. Viewer A is the reporter. The internal notes, plan and log reach only operators, with the
// conversation, so this sample (the person's view) has none.
import * as React from "react";
import { useShared } from "@a/hooks";

export function Seed() {
  const [view, setView] = useShared<unknown>("case/view", null);
  React.useEffect(() => {
    if (view) return;
    setView({ status: "fix_released", resolution: null, at: "2026-11-19T09:30:00.000Z", fix: { summary: "Tables show as cards on phones.", version: "c5a3fbaf01c5" }, ask: true });
  }, [view]);
  return null;
}
