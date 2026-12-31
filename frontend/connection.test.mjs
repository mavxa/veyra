import { chromium } from "playwright";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  for (const width of [320, 1440]) {
    const mobile = width === 320;
    const page = await browser.newPage({viewport: {width, height: 900}});
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/") return route.fulfill({contentType: "text/html",
        body: readFileSync("dist/index.html", "utf8").replace('lang="ru"', 'lang="en"')});
      return ["/app.css", "/app.js"].includes(path) ? route.fulfill({path: "dist" + path}) : route.abort();
    });
    await page.addInitScript(mobile => {
      let running = true, counter = 0;
      window.events = [];
      window.clip = "https://example.org/test-feed";
      if (!mobile) Object.defineProperty(navigator, "clipboard", {value: {
        readText: async () => {
          window.events.push("paste");
          if (!window.clip) throw Error("denied");
          return window.clip;
        }
      }});
      window.veyraRequest = async (action, args) => {
        if (action !== "list") window.events.push([action, args]);
        if (window.fail) return {error: "duplicate subscription"};
        return {nodes: [{id: "1", name: "Oslo", protocol: "vless", transport: "tcp", region: "", source: "Demo"}],
          sources: [{name: "Demo", manual: false}], outbounds: 1, routes: {}};
      };
      window.veyraMetrics = async () => ({
        events: [{time: 1700000000, kind: "ok"}, {time: 1699999990, kind: "offline"},
          {time: 1699999980, kind: "added", host: "example.org"}],
        running, sockets: 1, mode: "active", autoPool: 1, activeId: running ? "1" : null,
        uptimeSeconds: running ? 90061 + counter : null,
        proxyBytes: running ? {up: ++counter * 100, down: counter * 2000} : null,
      });
      window.veyra_stop = async () => { window.events.push("stop"); running = false; return {stopped:true}; };
      window.veyraApply = async () => { window.events.push("start"); running = true; return {started:true}; };
    }, mobile);
    await page.goto((mobile ? "http" : "https") + "://veyra.test/");
    const main = page.getByRole("main", {name:"Overview"});
    const button = name => main.getByRole("button", {name, exact: true});
    const timer = page.getByRole("timer");
    const events = () => page.evaluate(() => window.events);
    const refresh = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await main.locator(".connectionInfo strong").waitFor();
    assert.equal(await timer.textContent(), "25:01:01");
    assert.equal(await main.locator(".recent time").count(), 3);
    assert.match(await main.locator(".recent").innerText(), /Auto Detect added a domain · example.org/);
    assert.equal(await main.locator(".poolChanges, .selection, .checks").count(), 0);
    const holiday = button("Holiday decorations");
    assert.equal(await holiday.getAttribute("aria-pressed"), "false");
    await holiday.click();
    await page.locator("#veyra-holidays .garland").waitFor();
    for (const width of [320, 390, 640, 680, 681, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert(await holiday.evaluate(el => {
        const card = el.closest(".connection");
        const { right, bottom } = card.getBoundingClientRect();
        const tree = el.getBoundingClientRect();
        const actions = card.querySelector(".quickImport").getBoundingClientRect();
        return right - tree.right >= 0 && right - tree.right <= 26 &&
          bottom - tree.bottom >= 0 && bottom - tree.bottom <= 22 &&
          actions.right + 6 <= tree.left &&
          Math.abs(actions.top + actions.height / 2 - tree.top - tree.height / 2) < 1 &&
          getComputedStyle(el).backgroundColor === "rgba(0, 0, 0, 0)";
      }), `Holiday button placement at ${width}px`);
    }
    await page.setViewportSize({ width, height: 900 });
    assert(await page.locator(".holiday img").evaluate(el => el.naturalWidth > 0));
    assert.equal(await page.locator("#veyra-holidays").evaluate(el => getComputedStyle(el).pointerEvents), "none");
    await page.reload();
    await page.locator(".santaHat").waitFor();
    assert.equal(await holiday.getAttribute("aria-pressed"), "true");
    await holiday.click();
    await page.locator("#veyra-holidays, .santaHat").waitFor({state: "detached"});
    await main.locator(".connectionInfo strong").waitFor();
    assert((await page.locator(".release").textContent()).includes(readFileSync("../packages/VERSION","utf8").trim().split("-")[1]));
    await page.addStyleTag({content: ":root{--mavxa-accent:rgb(31, 122, 78)}"});
    for (const [selector, prop] of [[".fox rect", "fill"], [".connectPower", "color"]])
      assert.equal(await page.locator(selector).evaluate((el, p) => getComputedStyle(el)[p], prop), "rgb(31, 122, 78)");
    await page.waitForFunction(() => document.querySelector('[role="timer"]').textContent === "25:01:02");
    await refresh();
    await page.waitForFunction(() => document.querySelector(".readings b").textContent.endsWith(" B/s"));
    assert((await page.locator(".readings b").last().textContent()).endsWith(" KB/s"));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.reload();
    await main.locator(".connectionInfo strong").waitFor();
    assert.equal(await timer.textContent(), "25:01:01");
    await button("Add").click();
    const input = page.locator("#quick-input");
    const modal = page.getByRole("dialog");
    await input.fill("invalid");
    await button("Add keys").click();
    await modal.getByRole("alert").waitFor();
    await page.keyboard.press("Escape");
    await modal.waitFor({state:"hidden"});
    assert.deepEqual(await events(), []);
    await button("Paste").click();
    if (mobile) {
      await page.getByText(/Ctrl\+V/).waitFor();
      assert(await input.evaluate(el => document.activeElement === el));
      await page.keyboard.insertText("https://example.org/test-feed");
    }
    const name = modal.getByLabel("Subscription name");
    await name.fill("Demo");
    await button("Add subscription").click();
    await modal.getByRole("alert").waitFor();
    assert.deepEqual(await events(), mobile ? [] : ["paste"]);
    await name.fill("Test");
    await page.evaluate(() => window.fail = true);
    await button("Add subscription").click();
    await modal.getByRole("alert").filter({hasText:"already exists"}).waitFor();
    await page.evaluate(() => window.fail = false);
    await button("Add subscription").click();
    await modal.waitFor({state:"hidden"});
    assert.deepEqual((await events()).at(-1), ["subscribe", {name:"Test",url:"https://example.org/test-feed",agent:"",device:""}]);
    const keys = "trojan://sample@example.org:443\nss://sample@example.org:443";
    await page.evaluate(keys => window.clip = keys, keys);
    await button("Paste").click();
    if (mobile) await input.fill(keys);
    await page.getByText("Keys · 2").waitFor();
    await button("Add keys").click();
    await modal.waitFor({state:"hidden"});
    assert.deepEqual((await events()).at(-1), ["add", {links:keys}]);
    await page.evaluate(() => window.clip = "");
    await button("Paste").click();
    await page.getByText(/Ctrl\+V/).waitFor();
    assert.equal(await input.inputValue(), "");
    await button("Cancel").click();
    assert(await page.evaluate(() => !/test-feed|sample@/.test(JSON.stringify([localStorage,sessionStorage]))));
    page.once("dialog", dialog => dialog.dismiss());
    await button("Stop Veyra").click();
    assert(!(await events()).includes("stop"));
    page.on("dialog", dialog => dialog.accept());
    await button("Stop Veyra").click();
    await button("Start Veyra").waitFor();
    await page.getByText("Veyra is off").waitFor();
    assert.equal(await timer.textContent(), "00:00:00");
    await button("Start Veyra").click();
    await page.getByText("Veyra is on").waitFor();
    assert.deepEqual((await events()).slice(-2), ["stop", "start"]);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(width, "overview, theme, rates, timer, clipboard and power OK");
  }
} finally {
  await browser.close();
}
