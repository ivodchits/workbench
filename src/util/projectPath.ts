/** A path inside a project, from one relative to its folder, without `..`: what a
 *  run's orchestrator reads (autonomous plan AM3.1; AM6.7 on the run's home
 *  machine, which checks it again). */
export function projectPath(root: string, rel: string): string {
  const clean = rel.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!clean || clean.startsWith("/") || /^[a-z]:/i.test(clean) || clean.split("/").includes(".."))
    throw new Error("give a path relative to the project's folder, without '..'");
  return `${root.replace(/[\\/]+$/, "")}/${clean}`;
}
