import { expect } from "bun:test";
import { catalog } from "./genui-catalog-fixture.ts";

type Fixture = {
  readonly browser: Bun.WebView;
  readonly mount: () => Promise<void>;
  readonly paint: (session: string, payload: unknown, id: string) => Promise<void>;
  readonly ready: () => Promise<unknown>;
  readonly run: <T>(body: string) => Promise<T>;
};

export async function exerciseGenuiCatalog({ browser, mount, paint, ready, run }: Fixture, evidence?: string): Promise<void> {
  const render = (session = "catalog") => paint(session, catalog, "catalog-call");
  await mount();
  await render();
  const live = '.genui-card [role="tabpanel"]:not([hidden])';
  const tab = (index: number) => `.genui-card [role="tab"]:nth-child(${index + 1})`;
  const focus = (selector: string) => run(`document.querySelector(${JSON.stringify(selector)}).focus();`);
  const within = (selector: string) => run(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: "start" });`);
  const shot = async (name: string, selector: string) => {
    if (!evidence) return;
    await within(selector);
    await ready();
    await Bun.write(`${evidence}/${name}.png`, await browser.screenshot());
  };
  const snapshot = () => run(`const form = document.querySelector('.genui-card form');
    return { note: form.querySelector('textarea').value, strategy: form.querySelector('input[value="fast"]').checked,
      rating: form.querySelector('.genui-rating input:checked').value, time: form.querySelector('input[type=time]').value,
      preview: document.querySelector('.genui-preview dd').textContent, submit: form.querySelector('[type=submit]') === null,
      draft: window.draft.value, submits: window.attempts, sends: window.sends };`);
  for (const theme of ["light", "dark"]) for (const width of [1440, 390, 320]) {
    await browser.cdp("Emulation.setDeviceMetricsOverride", { width, height: 850, mobile: width < 760, deviceScaleFactor: 1 });
    await run(`document.documentElement.dataset.theme = '${theme}';`);
    for (const [index, name] of ["analytics", "decision", "workflow", "preview"].entries()) {
      await within(tab(index));
      await browser.click(tab(index));
      await ready();
      expect(await run(`const panel = document.querySelector(${JSON.stringify(live)});
        return { active: document.querySelector('.genui-tab[aria-selected="true"]').textContent,
          page: document.documentElement.scrollWidth > innerWidth,
          panel: panel.scrollWidth > panel.clientWidth };`)).toEqual({
        active: ["Evidence", "Decision", "Workflow", "Plan"][index], page: false, panel: false,
      });
      if (index === 1 && width <= 390) {
        expect(await run(`const matrix = document.querySelector(${JSON.stringify(live)}).querySelector('.genui-value-grid');
          const table = matrix.querySelector('table') ?? matrix;
          const region = table.closest('.markdown-table');
          return region.scrollWidth <= region.clientWidth + 1;`)).toBe(true);
      }
      await shot(`catalog-${theme}-${width}-${name}`, `.genui-card ${index === 0 ? ".genui-callout" : "[role=tablist]"}`);
      if (index === 0) {
        await shot(`catalog-${theme}-${width}-mix`, `${live} figure:nth-child(3)`);
        await shot(`catalog-${theme}-${width}-distribution`, `${live} figure:nth-child(5)`);
      }
      if (index === 2) await shot(`catalog-${theme}-${width}-queue`, `${live} .genui-task-list`);
      if (index === 3) await shot(`catalog-${theme}-${width}-preview-end`, `${live} .genui-field-wide`);
    }
  }
  await browser.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await focus(tab(0));
  await browser.press("Enter");
  expect(await run(`return [...document.querySelectorAll('.genui-figure .genui-plot')[0].querySelectorAll('text')]
    .map(label => label.textContent).filter(label => ['Mon', 'Tue', 'Wed', 'Thu'].includes(label));`)).toEqual(["Mon", "Tue", "Wed", "Thu"]);
  await focus(`${live} .genui-figure summary`);
  await browser.press("Enter");
  expect(await run(`return [...document.querySelectorAll('.genui-figure details[open] tbody tr:first-child > *')].map(cell => cell.textContent);`))
    .toEqual(["Mon", "-5"]);
  expect(await run(`const ring = document.querySelector('.genui-ring').getBoundingClientRect();
    return ring.height === ring.width && ring.height > 48 && document.querySelector('.genui-value-grid').innerText.includes('South');`)).toBe(true);
  await shot("catalog-keyboard-chart-data", `${live} .genui-figure summary`);
  await focus(tab(0));
  await browser.press("ArrowRight");
  expect(await run(`return document.activeElement.textContent;`)).toBe("Decision");
  await focus(`${live} .genui-ranked-row summary`);
  await browser.press("Enter");
  expect(await run(`return document.querySelector('.genui-ranked-row details[open] p')?.textContent;`))
    .toBe("Limits the first release to one cluster.");

  await within(tab(2));
  await browser.click(tab(2));
  const checks = `${live} .genui-task-list .genui-check`;
  await within(`${checks}:last-child`);
  await browser.click(`${checks}:last-child`);
  expect(await run(`return document.querySelector('.genui-check-progress').textContent;`)).toBe("2 / 2 complete");
  await focus(`${checks}:nth-last-child(2) input`);
  await browser.press("Space");
  expect(await run(`return [...document.querySelectorAll('.genui-task-list input')].map(input => input.checked);`)).toEqual([false, true]);
  await shot("catalog-checklist-after-pointer-and-keyboard", `${live} .genui-task-list`);

  await within(tab(3));
  await browser.click(tab(3));
  const form = `${live} form`;
  await focus(`${form} textarea`);
  await browser.press("End");
  await browser.press("Enter");
  await browser.cdp("Input.insertText", { text: "Review next." });
  await focus(`${form} input[value=safe]`);
  await browser.press("ArrowDown");
  await focus(`${form} .genui-rating input:checked`);
  await browser.press("ArrowRight");
  await focus(`${form} input[type=time]`);
  await browser.press("Enter");
  const plan = { note: "Compare the two candidate paths\nReview next.", strategy: true, rating: "4", time: "09:30",
    preview: "Accelerated rollout", submit: true, draft: "Existing catalog draft", submits: [], sends: 0 };
  expect(await snapshot()).toEqual(plan);
  await shot("catalog-preview-edited", `${live} .genui-field-wide`);

  await render("another-catalog");
  expect(await run(`return [...document.querySelectorAll('.genui-task-list input')].map(input => input.checked);`)).toEqual([true, false]);
  await mount();
  await render();
  expect(await run(`return document.querySelector('.genui-tab[aria-selected="true"]').textContent;`)).toBe("Plan");
  expect(await snapshot()).toEqual(plan);
  expect(await run(`return [...document.querySelectorAll('.genui-task-list input')].map(input => input.checked);`)).toEqual([false, true]);
  await browser.cdp("Emulation.clearDeviceMetricsOverride");
}
