import { plugin } from "bun";
// As scripts/build.ts loads them: Bun would otherwise turn .md into HTML, and tests would read another guide than agents get.
plugin({ name: "css-text", setup(b) { b.onLoad({ filter: /\.(css|md)$/ }, async (a) => ({ contents: `export default ${JSON.stringify(await Bun.file(a.path).text())}`, loader: "js" })); } });
