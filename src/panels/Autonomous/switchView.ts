// The title bar's Switch, as data (AM7.5): what it says and does for a project.

/** What the Switch shows and does for a project: in the mode, it flips the view;
 *  out of it, it enters the mode. */
export function switchFor(inMode: boolean, room: boolean): { label: string; title: string; on: boolean } {
  if (!inMode) return { label: "autonomous", title: "open the project's autonomous control room (Alt+Shift+A)", on: false };
  return room
    ? { label: "sessions", title: "switch to the project's sessions (Alt+Shift+A)", on: true }
    : { label: "autonomous", title: "switch to the autonomous control room (Alt+Shift+A)", on: false };
}
