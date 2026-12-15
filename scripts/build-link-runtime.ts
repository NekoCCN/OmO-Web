import { fileURLToPath } from "node:url";

// The shell passes this fixed program into srcdoc as text. It must not depend
// on shell bindings, eval, network access, or the sandbox having a real origin.
const root = new URL("../", import.meta.url);
const build = await Bun.build({
  entrypoints: [fileURLToPath(new URL("public/link-runtime.js", root))],
  target: "browser", format: "iife", minify: true,
});
if (!build.success || build.outputs.length !== 1 || !build.outputs[0]) throw new AggregateError(build.logs, "Link runtime build failed");
const code = await build.outputs[0].text();
const licenses = await Promise.all(["acorn", "periscopic", "zimmerframe"].map(async name => {
  const label = name === "periscopic" ? "periscopic and is-reference (MIT, Rich Harris)" : name;
  return `${label}\n${await Bun.file(new URL(`node_modules/${name}/LICENSE`, root)).text()}`;
}));
await Bun.write(new URL("dist/link-runtime.js", root), `/*!\n${licenses.join("\n")}\n*/\nconst linkRuntime = ${JSON.stringify(code)};\n`);
