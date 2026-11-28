// Model a tab whose permitted fixture sessions were already opened. Do not
// restore these IDs on reload: the app owns membership after its first load.
export function openedSessionsOnFirstLoad(url: string | URL, ids: readonly string[]): string {
  return `(() => {
    if (location.origin !== ${JSON.stringify(new URL(url).origin)} || window !== window.top) return;
    const marker = "omo-test-opened-sessions-initialized";
    if (sessionStorage.getItem(marker) !== null) return;
    if (sessionStorage.getItem("omo-web-open-sessions") === null) {
      sessionStorage.setItem("omo-web-open-sessions", ${JSON.stringify(JSON.stringify(ids))});
    }
    sessionStorage.setItem(marker, "1");
  })();`;
}

export async function seedOpenedSessions(browser: Bun.WebView, url: string | URL, ids: readonly string[]): Promise<void> {
  await browser.navigate("about:blank");
  await browser.cdp("Page.addScriptToEvaluateOnNewDocument", { source: openedSessionsOnFirstLoad(url, ids) });
}
