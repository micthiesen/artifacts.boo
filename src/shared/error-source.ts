// Which script an error in one of our own pages came from. Browsers' messages quote code and values, which are
// taken out before anything is kept, so without this Safari's "undefined is not an object" can't be traced.

/**
 * One of our own scripts with its line, column and build ("shell.js:1:2345@0123456789ab"; `bun run build` at that
 * commit makes the same file), or "outside" for code we didn't ship: an extension, or a script the browser app
 * adds to every page. Nothing else about outside code is kept, not even its address.
 */
export const ERROR_SOURCE = /^(?:outside|[a-z][a-z-]{0,30}\.js:\d{1,7}:\d{1,7}@(?:[0-9a-f]{12}|dev))$/;

function sourceOf(url: string, line: number | string, col: number | string, origin: string): string {
  const own = url.startsWith(`${origin}/static/`) ? /^([a-z-]+\.js)\?v=([0-9a-f]+|dev)$/.exec(url.slice(origin.length + 8)) : null;
  const source = own ? `${own[1]}:${line}:${col}@${own[2]}` : "outside";
  return ERROR_SOURCE.test(source) ? source : "outside";
}

/** Where an error was thrown: from the event's own fields, else the top of the stack. Null when the browser doesn't say. */
export function errorSource(error: unknown, origin: string, at?: { filename?: string; lineno?: number; colno?: number }): string | null {
  if (at?.filename) return sourceOf(at.filename, at.lineno ?? 0, at.colno ?? 0, origin);
  if (!(error instanceof Error) || typeof error.stack !== "string") return null;
  // Chrome's stack starts with the message, which can hold anything, a link with numbers after it included.
  const head = `${error.name}: ${error.message}`;
  const frames = error.stack.startsWith(head) ? error.stack.slice(head.length) : error.stack;
  for (const line of frames.split("\n")) {
    // Safari writes a frame of an injected script as "fn@", with no address; skipping it would blame our caller.
    if (line.endsWith("@")) return "outside";
    // "fn@url:1:2" in Safari and Firefox, "at fn (url:1:2)", "at url:1:2" or "at eval (eval at …, <anonymous>:1:2)" in Chrome. Built-in functions have no position.
    const m = /([^@()\s]*):(\d+):(\d+)\)?$/.exec(line.trim());
    if (m) return sourceOf(m[1]!, m[2]!, m[3]!, origin);
  }
  return null;
}
