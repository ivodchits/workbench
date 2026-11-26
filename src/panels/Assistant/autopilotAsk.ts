// What the autopilot button (the rail card's ⟳ and the console header's) says to
// Duck. The press is the go-ahead: Duck finds the plan itself (a plan file, else
// the steps the session's conversation shows) and starts, asking only when there's
// nothing to work from (`start_autopilot`'s description has the same order).

export function autopilotAsk(instanceId: string, title: string): string {
  return [
    `Put my session "${title}" (id ${instanceId}) on autopilot.`,
    "Read autopilot_sources for it: use a plan file it's working through;",
    "if there's none, work the steps out yourself from its conversation (its proposed plan, todos, my prompts, recent commits), even if they aren't laid out as a plan, and pass them as steps from the session.",
    "This button press is my go-ahead: start it without asking me to confirm or describe the steps, then tell me the plan you used.",
    "Ask me only if there's nothing at all to work a plan out from.",
  ].join(" ");
}
