import { expect, test } from "bun:test";
import { ERROR_SOURCE, errorSource } from "../src/shared/error-source.ts";

const ORIGIN = "https://acme.artifacts.test";
const SHELL = `${ORIGIN}/static/shell.js?v=0123456789ab`;
const OURS = "shell.js:1:2345@0123456789ab";
const withStack = (stack: string | undefined, message = "x") => Object.assign(new TypeError(message), { stack });
const from = (stack: string | undefined, message?: string) => errorSource(withStack(stack, message), ORIGIN);

test("our own script gives its name, line, column and build", () => {
  expect(errorSource(null, ORIGIN, { filename: SHELL, lineno: 1, colno: 2345 })).toBe(OURS);
  expect(OURS).toMatch(ERROR_SOURCE);
  // Rejections have only a stack: Safari's, then Chrome's.
  expect(from(`map@[native code]\nconnect@${SHELL}:1:2345\nmodule code@${SHELL}:1:9`)).toBe(OURS);
  expect(from(`@${SHELL}:1:2345`)).toBe(OURS);
  expect(from(`TypeError: x\n    at connect (${SHELL}:1:2345)\n    at ${SHELL}:1:9`)).toBe(OURS);
  expect(from(`TypeError: x\n    at async ${SHELL}:1:2345`)).toBe(OURS);
});

test("anything else is outside, with no address, id or name kept", () => {
  for (const filename of [`${ORIGIN}/a/aabcdefghijkl`, "user-script:3", "chrome-extension://abc/content.js", `https://evil.test/static/shell.js?v=0123456789ab`, `${ORIGIN}/static/shell.js?v=0123456789ab&t=secret`])
    expect(errorSource(null, ORIGIN, { filename, lineno: 1, colno: 2 })).toBe("outside");
  // Thrown by outside code that ours called, or the other way round: the top of the stack is where it was thrown.
  expect(from(`check@user-script:3:12:34\nconnect@${SHELL}:1:9`)).toBe("outside");
  expect(from(`hook@\nconnect@${SHELL}:1:9`)).toBe("outside");
  expect(from("@\nglobal code@")).toBe("outside");
  expect(from(`TypeError: x\n    at eval (eval at run (${SHELL}:1:9), <anonymous>:1:30)\n    at ${SHELL}:1:9`)).toBe("outside");
});

test("nothing is claimed when the browser doesn't say, and a message is never read as a place", () => {
  expect(errorSource("a string", ORIGIN)).toBeNull();
  expect(errorSource(null, ORIGIN, { filename: "" })).toBeNull();
  expect(from(undefined)).toBeNull();
  expect(from(`TypeError: failed at ${SHELL}:1:7\n    at f (<anonymous>)`, `failed at ${SHELL}:1:7`)).toBeNull();
});
