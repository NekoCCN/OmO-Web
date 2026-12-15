const assets: Readonly<Record<string, string>> = {
  "/": "public/index.html",
  "/auth/login": "public/login.html",
  "/login.css": "public/login.css",
  "/link-login.js": "public/link-login.js",
  "/link-page.js": "dist/link-page.js",
  "/styles.css": "public/styles.css",
  "/workbench.css": "public/workbench.css",
  "/context-controls.css": "public/context-controls.css",
  "/acp-placement.css": "public/acp-placement.css",
  "/tool-ledger.css": "public/tool-ledger.css",
  "/genui-relations.css": "public/genui-relations.css",
  "/genui-studio.css": "public/genui-studio.css",
  "/genui-practice.css": "public/genui-practice.css",
  "/genui-diagrams.css": "public/genui-diagrams.css",
  "/dag-graph.css": "public/dag-graph.css",
  "/agent-journal.css": "public/agent-journal.css",
  "/app.js": "dist/app.js",
  "/favicon.svg": "public/favicon.svg",
  "/icons.svg": "public/icons.svg",
};

// Viewer assets ship with the app but are served only by the protected viewer routes.
export const webAssetPaths: readonly string[] = [...Object.values(assets),
  "public/link-viewer.html", "public/link-viewer.js", "public/link-streams.js", "dist/link-runtime.js"];

function assetFile(path: string) {
  // Both src/web-assets.ts and the bundled dist/server.js sit one level below the root.
  return Bun.file(new URL(`../${path}`, import.meta.url));
}

export function webAsset(pathname: string) {
  if (Object.hasOwn(assets, pathname)) return assetFile(assets[pathname]);
}

export async function missingWebAssets(): Promise<readonly string[]> {
  const present = await Promise.all(webAssetPaths.map(path => assetFile(path).exists()));
  return webAssetPaths.filter((_, index) => !present[index]);
}
