import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { startApp } from "../src/server.ts";

// Run after bun run build; use an installed Playwright module and a disposable Chromium.
const { OMO_AUTH_PLAYWRIGHT, OMO_AUTH_CHROMIUM, OMO_AUTH_EVIDENCE } = process.env;
assert(OMO_AUTH_PLAYWRIGHT && OMO_AUTH_CHROMIUM, "Set absolute paths to Playwright's index.mjs and Chromium.");
const { chromium } = await import(pathToFileURL(OMO_AUTH_PLAYWRIGHT).href);
const temp = await mkdtemp(join(tmpdir(), "omo-cookie-chromium-"));
const password = randomBytes(24).toString("base64url");
const passwordFile = join(temp, "password");
await writeFile(passwordFile, password, { mode: 0o600 });
const app = await startApp({
  dataDir: join(temp, "data"), workspaces: [temp], port: 0,
  webEnv: { OMO_WEB_PASSWORD_FILE: passwordFile },
  engineCommand: [process.execPath, fileURLToPath(new URL("../test/engine-fixture.ts", import.meta.url))],
});
const baseURL = app.url.origin;
const online = '#connection[data-state="online"]';
const cookie = async context => (await context.cookies()).find(row => row.name === `omo_web_session_${app.url.port}`);
const capture = (page, name) => OMO_AUTH_EVIDENCE ? page.screenshot({ path: join(OMO_AUTH_EVIDENCE, `${name}.png`) }) : undefined;
const signIn = async (surface, remember = false) => {
  await surface.locator("#password").fill(password);
  if (remember) await surface.locator('[name="remember"]').check();
  await surface.locator('button[type="submit"]').click();
};
const openRail = async (page, width) => {
  if (width === 390 && await page.locator("#open-navigation").getAttribute("aria-expanded") !== "true") {
    await page.locator("#open-navigation").click();
  }
};
try {
  for (const width of [390, 1440]) {
    const profile = join(temp, `chrome-${width}`);
    const options = { viewport: { width, height: width === 390 ? 780 : 900 }, baseURL,
      executablePath: OMO_AUTH_CHROMIUM, locale: width === 390 ? "zh-CN" : "en-US", headless: true,
      args: ["--disable-password-manager-reauthentication"], ...(width === 390 ? { hasTouch: true, isMobile: true } : {}) };
    let context = await chromium.launchPersistentContext(profile, options);
    try {
      let [page] = context.pages();
      await page.goto("/");
      const title = width === 390 ? "登录工作台" : "Sign in to your workbench";
      assert.equal(await page.locator("h1").textContent(), title);
      assert.equal(await page.locator('[name="remember"]').isChecked(), false);
      for (const colorScheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme });
        const geometry = await page.locator("main").evaluate(el => {
          const frame = el.getBoundingClientRect();
          return { fits: frame.left >= 0 && frame.right <= innerWidth && frame.top >= 0 && frame.bottom <= innerHeight,
            pageColor: getComputedStyle(document.body).backgroundColor, scroll: document.documentElement.scrollWidth > innerWidth };
        });
        assert.deepEqual(geometry, { fits: true, scroll: false,
          pageColor: colorScheme === "light" ? "rgb(243, 246, 251)" : "rgb(20, 24, 33)" });
        await capture(page, `login-${width}-${colorScheme}`);
      }
      await page.keyboard.press("Tab");
      assert.equal(await page.locator(":focus-visible").getAttribute("hreflang"), width === 390 ? "en" : "zh-CN");
      await page.keyboard.press("Enter");
      await page.waitForURL(width === 390 ? "**/auth/login?lang=en" : "**/auth/login?lang=zh");
      await page.locator("#password").fill("incorrect");
      const rejection = page.waitForResponse(response => response.request().method() === "POST" && response.url().includes("/auth/login"));
      await page.locator("#password").press("Enter");
      assert.equal((await rejection).status(), 401);
      await page.getByRole("alert").waitFor();
      assert.equal(await page.locator("#password").inputValue(), "");
      assert.equal(await cookie(context), undefined);
      assert(!page.url().includes("incorrect"));
      await capture(page, `login-${width}-error`);
      await signIn(page, width === 1440);
      await page.waitForURL(`${baseURL}/`);
      await page.locator(online).waitFor({ state: "attached" });
      const signed = await cookie(context);
      assert(signed?.httpOnly && signed.sameSite === "Strict");
      assert.equal(await page.evaluate(() => document.cookie.includes("omo_web_session")), false);
      if (width === 390) {
        assert.equal(signed.expires, -1);
        await page.reload();
        await page.locator(online).waitFor({ state: "attached" });
      } else {
        assert(signed.expires > Date.now() / 1000 + 6 * 86400);
        await context.close();
        context = await chromium.launchPersistentContext(profile, options);
        [page] = context.pages();
        await page.goto("/");
        await page.locator(online).waitFor({ state: "attached" });
        assert.equal((await cookie(context))?.value, signed.value, "Chrome keeps opt-in cookie across a clean profile restart");
      }
      await openRail(page, width);
      await page.locator("#new-sidebar").click();
      await page.locator('#new-form button[type="submit"]').click();
      await page.locator("#new-dialog").waitFor({ state: "hidden" });
      const send = page.locator("#send");
      const prompt = page.locator("#prompt");
      await prompt.fill("Unsaved fixture draft");
      assert(await send.isEnabled());

      const writes = [];
      page.on("request", request => {
        if (request.method() === "POST" && new URL(request.url()).pathname.startsWith("/api/")) writes.push(request.url());
      });
      const selected = await page.locator('#session-list .session-link[aria-current="true"]').getAttribute("data-session");
      const bootstrap = await context.request.get("/api/bootstrap");
      const { token } = await bootstrap.json();
      const revoke = await context.request.post("/auth/logout", { data: {}, headers: { Origin: baseURL, "X-OmO-Token": token } });
      assert.equal(revoke.status(), 200);
      const recovery = page.locator("#auth-recovery[open]");
      const frame = page.frameLocator("#auth-recovery-frame");
      await frame.locator("#password").waitFor({ timeout: 15000 });
      assert.equal(await prompt.inputValue(), "Unsaved fixture draft");
      assert(await send.isDisabled());
      await capture(page, `login-${width}-reauth`);
      await signIn(frame);
      await recovery.waitFor({ state: "hidden", timeout: 6000 });
      await page.locator(online).waitFor({ state: "attached" });
      assert.equal(await prompt.inputValue(), "Unsaved fixture draft");
      assert.equal(await page.locator('#session-list .session-link[aria-current="true"]').getAttribute("data-session"), selected);
      assert(await send.isEnabled());
      assert.deepEqual(writes, []);
      await openRail(page, width);
      await page.locator("#auth-sign-out").click();
      await page.locator("#password").waitFor();
      assert.equal(await cookie(context), undefined);
      assert.equal((await context.request.get("/api/bootstrap")).status(), 401);
      console.log(`${width}px: login / bilingual keyboard / light & dark / ${width === 1440 ? "remember + browser restart" : "session cookie + reload"} / revoked SSE → sign in with intact draft / logout, ${writes.length} replayed API writes`);
    } finally { await context.close(); }
  }
} finally {
  await app.stop();
  await rm(temp, { recursive: true, force: true });
}
