// A fenced code block's Copy button: copies the block's text and says what happened.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";

GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const React = await import("react");
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { markdownComponents } = await import("./mdx.tsx");

afterAll(async () => {
  await new Promise((r) => setTimeout(r, 20));
  await GlobalRegistrator.unregister();
});

async function mount() {
  document.body.innerHTML = "";
  const container = document.createElement("div");
  document.body.appendChild(container);
  const Pre = markdownComponents.pre as React.ComponentType<{ children: React.ReactNode }>;
  await act(async () =>
    createRoot(container).render(
      <Pre>
        <code>{"bun install\nbun test\n"}</code>
      </Pre>,
    ),
  );
  return container;
}

test("Copy puts the block's text on the clipboard, without its last newline, and says so", async () => {
  const container = await mount();
  let copied = "";
  (document as { execCommand?: unknown }).execCommand = () => false;
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void (copied = t) } });
  const button = container.querySelector("button")!;
  expect(button.textContent).toBe("Copy code");
  const said = () => container.querySelector("[role=status]")?.textContent;
  await act(async () => button.click());
  expect(copied).toBe("bun install\nbun test");
  expect(button.textContent).toBe("Copied code");
  expect(said()).toBe("Copied the code");
  // Listen never reads the button, and the block itself is still the pre.
  expect(button.getAttribute("data-speak")).toBe("skip");
  expect(container.querySelector("pre")?.textContent).toBe("bun install\nbun test\n");
});

test("a refused copy says so instead of claiming it worked", async () => {
  const container = await mount();
  (document as { execCommand?: unknown }).execCommand = () => false;
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => Promise.reject(new Error("denied")) } });
  const button = container.querySelector("button")!;
  await act(async () => button.click());
  expect(button.textContent).toBe("Couldn't copy code");
  expect(container.querySelector("[role=status]")?.textContent).toBe("Couldn't copy the code");
});
