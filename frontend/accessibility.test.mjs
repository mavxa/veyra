import { chromium } from "playwright";
import assert from "node:assert/strict";

const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  for (const lang of ["ru", "en"]) {
    const ru = lang === "ru";
    const page = await browser.newPage({
      viewport: { width: ru ? 390 : 1280, height: 844 },
    });
    page.setDefaultTimeout(3000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/") return route.fulfill({
        contentType: "text/html",
        body: `<html lang="${lang}"><link rel="stylesheet" href="/app.css">
          <body><div id="veyra"></div><script type="module" src="/app.js"></script></body></html>`,
      });
      return ["/app.css", "/app.js"].includes(path)
        ? route.fulfill({ path: "dist" + path })
        : route.abort();
    });
    let empty = true, saves = 0;
    await page.exposeFunction("veyraRequest", async (action) => {
      if (action === "transport") {
        saves++;
        await new Promise((done) => setTimeout(done, 50));
      }
      return {
        nodes: empty ? [] : [{
          name: "Oslo", id: "1", source: "Demo", enabled: true, eligible: true,
          protocol: "trojan", transport: "tcp", region: "", capabilities: { via: true },
        }],
        sources: empty ? [] : [{ name: "Demo", manual: true }],
        outbounds: empty ? 0 : 1,
        routes: {},
      };
    });
    await page.goto("https://veyra.test/");
    const client = await page.context().newCDPSession(page);
    const tree = async () => (await client.send("Accessibility.getFullAXTree"))
      .nodes.filter((node) => !node.ignored);
    const prop = (node, name) => node?.properties?.find((p) => p.name === name)?.value.value;
    const press = (key) => page.keyboard.press(key);
    const focused = (locator) => locator.and(page.locator(":focus")).waitFor();
    const nav = page.getByRole("navigation", { name: ru ? "Разделы Veyra" : "Veyra sections" });
    const main = page.getByRole("main");
    const skip = page.getByRole("link", { name: ru ? "Перейти к содержимому" : "Skip to content" });
    const search = page.getByRole("searchbox", { name: ru ? "Поиск сервера" : "Find server" });
    const reload = page.getByRole("button", { name: ru ? "Перечитать каталог" : "Reload catalog" });
    await page.locator("fieldset:enabled").first().waitFor();
    await press("Tab");
    await focused(skip);
    await press("Enter");
    await focused(main);
    const heading = main.locator("#veyra-heading");
    const hasOutline = (locator) => locator.evaluate(el => getComputedStyle(el).outlineStyle !== "none");
    assert(await hasOutline(heading), "Keyboard focus should mark the section heading");
    await press("Tab");
    await focused(reload);
    await press("Tab");
    await focused(main.getByRole("button", { name: ru ? "Добавить" : "Add", exact: true }));
    await press("Enter");
    await focused(page.locator("#quick-input"));
    await press("Escape");
    await focused(main.getByRole("button", { name: ru ? "Добавить" : "Add", exact: true }));
    await press("Tab");
    await focused(main.getByRole("button", { name: ru ? "Вставить" : "Paste", exact: true }));
    await press("Tab");
    await focused(main.locator(".connection .holiday"));
    await nav.getByRole("button", { name: ru ? "Серверы" : "Servers" }).press("Enter");
    await skip.press("Enter");
    await focused(main);
    await press("Tab");
    await focused(search);
    await press("Tab");
    await focused(reload);
    await press("Tab");
    await focused(page.getByRole("button", { name: ru ? "Добавить источник" : "Add source" }));
    await press("Enter");
    await focused(page.getByRole("main", { name: ru ? "Подписки" : "Subscriptions" }));

    await heading.click();
    assert(!await hasOutline(main), "Mouse clicks should not outline the entire section");
    await skip.focus();
    const buttons = nav.getByRole("button");
    assert.equal(await buttons.count(), 12);
    for (const button of await buttons.all()) {
      await press("Tab");
      await focused(button);
      await press("Enter");
      const name = await button.innerText();
      await page.getByRole("main", { name, exact: true }).waitFor();
      assert.equal(await nav.locator('[aria-current="page"]').innerText(), name);
      const nodes = await tree();
      const match = (role) => nodes.find((n) => n.role.value === role && n.name?.value === name);
      assert(match("main"), name);
      assert.equal(prop(match("heading"), "live"), "polite", name);
      assert.equal(prop(match("button"), "pressed"), "true", name);
      for (const node of nodes) {
        if (["button", "switch", "combobox", "textbox", "searchbox", "spinbutton", "checkbox"].includes(node.role.value))
          assert(node.name?.value, name + ": unnamed " + node.role.value);
      }
    }

    await buttons.first().press("Enter");
    const servers = ru ? "Серверы" : "Servers";
    await nav.getByRole("button", { name: servers }).press("Space");
    await skip.press("Enter");
    await focused(page.getByRole("main", { name: servers }));
    await press("Tab");
    await focused(search);
    empty = false;
    await reload.press("Enter");
    const edit = page.getByRole("button", { name: ru ? "Соединение Oslo" : "Connection Oslo" });
    await edit.focus();
    for (const action of ["Escape", "Cancel", "Save"]) {
      await press("Enter");
      const dialog = page.getByRole("dialog", { name: ru ? "Соединение · Oslo" : "Connection · Oslo" });
      await dialog.waitFor();
      const modalTree = await tree();
      assert(!modalTree.some((n) => n.role.value === "navigation"));
      const hop = modalTree.find((n) => n.role.value === "combobox" && prop(n, "focused"));
      assert.equal(hop?.name.value, ru ? "Первый узел" : "First hop");
      assert(hop.description?.value);
      if (action === "Escape") await press("Escape");
      else {
        await press("Tab");
        if (action === "Cancel") await press("Tab");
        await press("Enter");
      }
      await dialog.waitFor({ state: "detached" });
      await focused(edit);
      assert.equal(saves, action === "Save" ? 1 : 0);
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log(lang, "keyboard and accessibility tree OK");
  }
} finally {
  await browser.close();
}
