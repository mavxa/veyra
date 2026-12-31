import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = process.argv[2];
assert(root, "Pass a local copy of LuCI static theme directories");
const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  for (const theme of ["bootstrap", "mavxa", "vantage", "glass"]) {
    const read = (file) =>
      readFileSync(root + "/" + theme + "/" + file, "utf8");
    const base = read(theme === "vantage" ? "vantage.css" : theme === "glass" ? "css/cascade.css" : "cascade.css").replace('@import url("base.css");', () =>
      theme === "mavxa" ? read("base.css") : "",
    );
    for (const light of [true, false]) for (const width of [390, 1440]) {
      const css = base + (theme === "glass" && !light ? read("css/dark.css") : "");
      const page = await browser.newPage({
        viewport: { width, height: 844 },
        colorScheme: light ? "dark" : "light",
      });
      await page.route("**/*", (route) => route.abort());
      const mode = light ? "light" : "dark";
      const attr =
        theme === "glass" ? 'data-theme="' + mode + '"' :
        theme === "bootstrap" || theme === "vantage"
          ? 'data-darkmode="' + !light + '"'
          : 'data-color-scheme="' + mode + '"';
      await page.setContent(
        '<html lang="en" ' +
          attr +
          "><head><style>" +
          css +
          '</style></head><body><div id="view"><div><div id="veyra"></div></div></div></body></html>',
      );
      await page.addStyleTag({ path: "dist/app.css" });
      await page.addScriptTag({ path: "dist/app.js", type: "module" });
      await page
        .getByRole("navigation").getByRole("button", { name: "Servers", exact: true })
        .waitFor({ timeout: 3000 });
      const result = await page.evaluate((theme) => {
        const ref = document.createElement("span");
        ref.style.background =
          "var(" +
          (theme === "glass" ? "--color-bg" : theme === "vantage" ? "--v-bg" : theme === "bootstrap" ? "--background-color-high" : "--mavxa-bg") +
          ")";
        ref.style.color =
          "var(" +
          (theme === "glass" ? "--color-primary" : theme === "vantage" ? "--v-accent" : theme === "bootstrap" ? "--primary-color-high" : "--mavxa-accent") +
          ")";
        document.body.append(ref);
        const ui = getComputedStyle(document.querySelector("#veyra"));
        return [
          ui.colorScheme,
          ui.backgroundColor,
          getComputedStyle(ref).backgroundColor,
          getComputedStyle(document.querySelector(".brand rect")).fill,
          getComputedStyle(ref).color,
          document.documentElement.scrollWidth,
        ];
      }, theme);
      console.log(theme, mode, result);
      assert.equal(result[0], mode);
      assert.equal(result[1], result[2]);
      assert.equal(result[3], result[4]);
      assert(result[5] <= width);
      const tabs = page
        .getByRole("navigation", { name: "Veyra sections" })
        .getByRole("button");
      assert.equal(await tabs.count(), 12);
      for (const name of ["Overview", "Subscriptions", "Groups", "Routing", "Lists", "Devices", "DNS", "Statistics", "Diagnostics", "Logs", "Settings", "Servers"]) {
        const tab = page.getByRole("navigation").getByRole("button", { name, exact: true });
        await tab.focus();
        await page.keyboard.press("Enter");
        await page
          .locator('nav button[aria-pressed="true"]')
          .filter({ hasText: name })
          .waitFor({ timeout: 1500 });
        assert(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
      }
      await page.close();
    }
  }
} finally {
  await browser.close();
}
