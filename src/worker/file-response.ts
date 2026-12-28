// An uploaded file's answer, in a workspace and on its site. Audio and video ask for it in ranges: Safari on an
// iPhone starts with bytes=0-1 and won't play a file that comes back whole.

/** The one range asked for, "unsatisfiable", or null to send the whole file (none, several, or not understood). */
function rangeOf(header: string | null, size: number): { start: number; end: number } | "unsatisfiable" | null {
  const m = /^bytes=(\d*)-(\d*)$/i.exec(header?.trim() ?? "");
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) {
    const last = Number(m[2]);
    return last && size ? { start: Math.max(0, size - last), end: size - 1 } : "unsatisfiable";
  }
  const start = Number(m[1]);
  if (m[2] && Number(m[2]) < start) return null;
  if (start >= size) return "unsatisfiable";
  return { start, end: m[2] ? Math.min(Number(m[2]), size - 1) : size - 1 };
}

export function fileResponse(request: Request, file: { contentType: string; data: ArrayBuffer }, cacheControl: string): Response {
  const size = file.data.byteLength;
  const headers = new Headers({
    "Content-Type": file.contentType,
    "Accept-Ranges": "bytes",
    // SVGs and HTML can't run script or reach anything when opened directly.
    "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": cacheControl,
    "Cross-Origin-Resource-Policy": "cross-origin",
  });
  // These files have no ETag or date, so an If-Range can't match: it gets the whole file.
  const range = request.method === "GET" && !request.headers.has("If-Range") ? rangeOf(request.headers.get("Range"), size) : null;
  if (range === "unsatisfiable") {
    headers.set("Content-Range", `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  if (!range) return new Response(file.data, { headers });
  headers.set("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
  return new Response(file.data.slice(range.start, range.end + 1), { status: 206, headers });
}
