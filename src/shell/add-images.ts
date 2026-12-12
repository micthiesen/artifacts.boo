// Add images (the Manage panel): a picked photo is drawn again in the browser, smaller, and saved as WebP or
// JPEG. Drawing it again is what drops the file's location and camera details and turns it the right way up;
// nothing of the original file but its pixels and its name is sent.

/** Longest side kept, in pixels. */
const MAX_SIDE = 1920;
/** The server's limit for one uploaded file (ASSET_MAX_BYTES in src/worker/mcp.ts), with room to spare. */
const MAX_BYTES = 1.4 * 1024 * 1024;

export type ReadyImage = { blob: Blob; name: string };

function encode(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

function draw(source: ImageBitmap | HTMLImageElement, width: number, height: number, matte: boolean): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("this browser can't resize images");
  // JPEG has no transparency: see-through parts would come out black.
  if (matte) {
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
  }
  ctx.drawImage(source, 0, 0, width, height);
  return canvas;
}

async function decode(file: File): Promise<{ source: ImageBitmap | HTMLImageElement; width: number; height: number; close(): void }> {
  if ("createImageBitmap" in window) {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch {
      // Some browsers decode a format in <img> that createImageBitmap refuses.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => {} };
  } catch {
    throw new Error("this browser can't read that image");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The file's name as an asset name: its stem, tidied, with the new format's extension. */
function nameFor(original: string, type: string): string {
  const stem = original
    .replace(/\.[^.]*$/, "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${stem || "image"}.${type === "image/webp" ? "webp" : "jpg"}`;
}

/** Resize and re-encode one picked file. Throws with a sentence a person can read. */
export async function prepareImage(file: File): Promise<ReadyImage> {
  if (!file.type.startsWith("image/")) throw new Error("that isn't an image");
  const image = await decode(file);
  try {
    if (!image.width || !image.height) throw new Error("this browser can't read that image");
    let scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
    // Smaller and plainer until it fits; a photo fits at the first try.
    for (let attempt = 0; attempt < 6; attempt++) {
      const width = Math.max(1, Math.round(image.width * scale));
      const height = Math.max(1, Math.round(image.height * scale));
      const quality = attempt === 0 ? 0.85 : 0.75;
      // Not every browser writes WebP: one that can't hands back a PNG, and gets a JPEG instead.
      let blob = await encode(draw(image.source, width, height, false), "image/webp", quality);
      if (!blob || blob.type !== "image/webp") blob = await encode(draw(image.source, width, height, true), "image/jpeg", quality);
      if (!blob) throw new Error("this browser can't resize images");
      if (blob.size <= MAX_BYTES) return { blob, name: nameFor(file.name, blob.type) };
      scale *= 0.8;
    }
    throw new Error("it is still too large after resizing");
  } finally {
    image.close();
  }
}

/** Save a prepared image with the artifact. Resolves to the path it got (assets/<name>, never replacing a file already there). */
export async function uploadImage(artifactId: string, image: ReadyImage): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`/api/a/${encodeURIComponent(artifactId)}/upload?name=${encodeURIComponent(image.name)}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": image.blob.type },
      body: image.blob,
    });
  } catch {
    throw new Error("the connection dropped");
  }
  const json = (await res.json().catch(() => ({}))) as { ok?: boolean; path?: string; error?: string; text?: string };
  if (!res.ok || json.ok === false || !json.path) throw new Error(String(json.error ?? json.text ?? `request failed (${res.status})`));
  return json.path;
}
