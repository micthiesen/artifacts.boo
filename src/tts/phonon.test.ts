import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ASSET_LIMIT, PART_LIMIT, splitParts, WASM_SHA256 } from "../../scripts/build-tts.ts";
import { speechBounds } from "./dsp.ts";
import type { TtsManifest } from "./types.ts";

const ROOT = join(import.meta.dir, "../..");
const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

describe("the vendored runtime", () => {
  test("its WebAssembly is the build at the pinned commit", () => {
    for (const level of ["simd", "relaxed"] as const) {
      expect(sha256(readFileSync(join(ROOT, `vendor/phonon/wasm/phonon-cpu-${level}.wasm`)))).toBe(WASM_SHA256[level]);
    }
  });

  test("it names no download and none of Gradium's non-commercial 40M models", () => {
    const files = ["files", "engine", "lm", "cpu", "checkpoint"].map((f) => readFileSync(join(ROOT, `vendor/phonon/src/${f}.ts`), "utf8")).join("\n");
    expect(files).not.toMatch(/phonon-40m|huggingface\.co/i);
  });
});

describe("splitParts", () => {
  test("parts are within the limit, near-equal, and join back to the file", () => {
    const data = new Uint8Array(1000).map((_, i) => i * 7);
    for (const limit of [1000, 999, 400, 333, 1]) {
      const parts = splitParts(data, limit);
      expect(parts.length).toBe(Math.ceil(1000 / limit));
      for (const p of parts) expect(p.byteLength).toBeLessThanOrEqual(limit);
      expect(Buffer.concat(parts)).toEqual(Buffer.from(data));
    }
    expect(splitParts(new Uint8Array(0)).length).toBe(1);
  });

  const out = join(ROOT, "node_modules/.cache/tts");
  test.skipIf(!existsSync(join(out, "manifest.json")))("the built weights' parts each fit one static asset and join to the pinned file (needs bun scripts/build-tts.ts)", () => {
    const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8")) as TtsManifest;
    expect(manifest.weights.length).toBe(2);
    const parts = manifest.weights.map((w, i) => {
      const part = readFileSync(join(out, `out/phonon-31m-en.int8.part${i + 1}.bin`));
      expect(part.byteLength).toBe(w.bytes);
      expect(part.byteLength).toBeLessThanOrEqual(PART_LIMIT);
      expect(part.byteLength).toBeLessThan(ASSET_LIMIT);
      return part;
    });
    expect(sha256(Buffer.concat(parts))).toBe("94f9899fe623251260f30892db8356c7293da09196dc9df9c3c4bb1ddc4f5a85");
  });
});

describe("speechBounds", () => {
  test("finds the sound between silences, to the 10 ms window", () => {
    const pcm = new Float32Array(24000);
    for (let i = 4800; i < 12000; i++) pcm[i] = 0.3 * Math.sin(i / 5);
    expect(speechBounds(pcm, 24000)).toEqual([4800, 12000]);
    expect(speechBounds(new Float32Array(2400), 24000)).toEqual([0, 0]);
  });
});
