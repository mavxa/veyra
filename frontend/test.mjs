import { chromium } from "playwright";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const state = mkdtempSync(resolve(tmpdir(), "veyra-test-"));
    try {
      function cli(action, r = {}) {
        const result = spawnSync("../backend/target/debug/veyra", [action], {
          env: { ...process.env, VEYRA_DIR: state },
          input: JSON.stringify(r),
          encoding: "utf8",
        });
        assert(!result.stdout.includes("secret-"));
        return JSON.parse(result.stdout);
      }
      const attempts = [];
      let inFlight = 0;
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        colorScheme: width === 390 || width === 1440 ? "dark" : "light",
      });
      page.setDefaultTimeout(5000);
      await page.route("**/*", (route) => {
        const file = new URL(route.request().url()).pathname;
        if (/^\/flags\/[a-z]{2}\.svg$/.test(file))
          return route.fulfill({
            path: "node_modules/flag-icons/flags/4x3/" + file.split("/").pop(),
          });
        return ["/", "/app.js", "/app.css"].includes(file)
          ? route.fulfill({
              path: "dist" + (file === "/" ? "/index.html" : file),
            })
          : route.abort();
      });
      await page.exposeFunction("veyraRequest", async (action, args) => {
        if (action === "subscribe") {
          assert.equal(++inFlight, 1);
          attempts.push(args.name);
          await new Promise(done => setTimeout(done, 40));
          inFlight--;
          if (args.name === "B" && attempts.length === 2) return {error: "fetch"};
          return cli("import", {name:args.name,body:link(args.name === "A" ? 11 : 12, args.name)});
        }
        return (
        action === "geo"
          ? {
              geo: {
                free: 18500,
                busy: false,
                daily: false,
                files: ["geosite", "geoip"].map((kind) => ({
                  kind,
                  managed: false,
                  size: 0,
                })),
              },
            }
          : action === "list"
            ? cli("list")
            : cli("rpc", { payload: JSON.stringify({ ...args, action }) }),
      ); });
      const link = (i, name) =>
        "trojan://secret-" + i + "@example.org:443#" + name;
      const seed = cli("import", {
        name: "Primary",
        body: [
          link(1, "DE Berlin"),
          link(2, "RU Moscow"),
          link(3, "LTE Helsinki"),
        ].join("\n"),
      });
      assert.equal(seed.outbounds, 3);
      await page.addInitScript(() => {
        let first = true;
        window.veyra_history = async () => ({
          [(await window.veyraRequest("list", {})).nodes[0].id]: [
            [1, 45],
            [2, null, "tls"],
            [3, 67],
          ],
        });
        window.veyraProbe = async (ids, service) => {
          window.checkedIds = ids;
          if (service)
            return Object.fromEntries(ids.map((id) => [id, { code: "401" }]));
          if (first) {
            first = false;
            return { error: "busy" };
          }
          return Object.fromEntries(ids.map((id) => [id, { ms: 172 }]));
        };
        window.veyraSettings = async () => ({
          iface: "br-lan",
          devices: ["wg0", "wan"],
          total: innerWidth === 1440 ? 485 : 480, available: innerWidth === 1440 ? 220 : innerWidth === 390 ? 50 : 170,
          storage: innerWidth === 320 ? 8 : innerWidth === 768 ? 32 : innerWidth === 1440 ? 94 : 80,
          parallel: 0,
          stable: true,
          ip: "192.168.2.1",
          clients: [
            {
              name: "Laptop",
              observed: 3145728, hour: 1048576, week: 7340032,
              sampled: 1700000000,
              ip: "192.168.1.9",
              mac: "02:00:00:00:00:09",
              recent: true,
            },
          ],
          profile: 0,
          jitter: 50,
          loss: 600,
          lan: true,
          dns: true,
          quic: false,
          ntp: false,
          interval: 10,
          failures: 2,
          health_minutes: 3,
          sweep_minutes: 5,
          hold_minutes: 5,
          switch_percent: 15,
          probe_timeout: 4,
        });
        window.veyraConfigure = async (payload) => JSON.parse(payload);
        window.veyraMetrics = async () => ({
          running,
          boot: false,
          selection: {why: "confirm", threshold: 15, score: 61.08, other: {id: "b", score: 45.89}},
          autoPool: running ? (activeId ? 1 : 2) : null,
          activeId: running ? activeId : null,
          sockets: 18,
          mode: "active",
          bytes: 4411200,
          packets: 3120,
        });
        let running = true,
          activeId = null;
        window.veyraBoot = async (boot) => ({ boot });
        window.veyra_stop = async () => ({ stopped: !(running = false) });
        const requestLive = window.veyraRequest;
        window.veyraRequest = async (action, args) => {
          const result = await requestLive(action, args);
          result.detected = [
            "sample.example.org",
            ...Array.from(
              { length: 50 },
              (_, i) => "auto" + i + ".example.org",
            ),
          ];
          if (action === "list" && running)
            result.poolDelta = {
              loaded: 2,
              added: 1,
              removed: 1,
              addedIds: [result.nodes[1]?.id ?? "absent"],
              removedIds: ["000000000000000000000000"],
            };
          if (args.live && !result.error && args.id === "auto" && window.coldPin) {
            result.live = false;
          } else if (args.live && !result.error) {
            activeId = result.selected;
            result.live = true;
          }
          return result;
        };
        window.veyraApply = async () => {
          if (running && !window.coldPin) throw Error("unexpected restart");
          window.coldPin = false;
          activeId = (await window.veyraRequest("list", {})).selected;
          running = true;
          return { started: true };
        };
        window.veyra_usage = async () => ({
          updated: 123456,
          hourly: { 34: [500, 1000] },
          periods: [
            {},
            {
              [(await window.veyraRequest("list", {})).nodes[0].id]: [
                1024, 2097152,
              ],
            },
            {},
          ],
        });
        window.veyra_diagnostics = async () => ({
          counts: [141, 27, 3],
          decisions: [{id: 42, policy: "Media", network: "TCP", port: 443, age: 3, tag: "iface-wg0"}],
          groupEvents: [
            { time: 1700000000, group: "Media", decision: { state: "reserve", ids: ["abc12345"] } },
          ],
          detectEvents: [["1700000000", "added", "office.example"]],
          adguard: true,
          adguardDns: false,
          lanDns: true,
          version: "26",
          dns: true,
          https: true,
          nft: true,
          logs: ["sing-box stop"],
        });
      });
      const panel = width === 390 || width === 1440 ? "http://veyra.test/" : "https://veyra.test/";
      await page.goto(panel);
      const showServers = () => page.getByRole("navigation").getByRole("button", { name: /^(Servers|Серверы)$/ }).click();
      await page.locator(".connection").waitFor();
      await showServers();
      await page.getByText("DE Berlin", { exact: true }).waitFor();
      const button = (name) => page.getByRole("button", { name, exact: true });
      await page.locator(".stability").first().waitFor();
      await page.getByText("67 мс").first().waitFor();
      await page.locator(".stability").first().hover();
      await page.getByRole("tooltip").waitFor();
      await page.getByText(/В Xray 2 .*\+1 \/ −1/).waitFor();
      const changes = page.locator(".poolChanges");
      await changes.locator("summary").click();
      await button("Проверить новые · 1").click();
      await changes.getByText("172 мс").waitFor();
      await changes.getByText(/ответили 1 · ошибки 0 · без замера 0/).waitFor();
      assert.deepEqual(await page.evaluate(() => window.checkedIds), [
        seed.nodes[1].id,
      ]);
      await changes.locator("summary").click();
      await button("Статистика").click();
      await page.locator(".trafficChart").waitFor();
      assert.equal(await page.locator(".trafficChart button").count(), 24);
      await page.getByText("↓ 2.00 MiB · ↑ 1.0 KiB").first().waitFor();
      await button("Подписки").click();
      await page
        .getByLabel("Ключи", { exact: true })
        .fill(
          link(4, "FR Paris").replace(
            "#",
            "?type=xhttp&mode=stream-up&extra=%7B%22xmux%22:%7B%22maxConcurrency%22:6%7D%7D#",
          ),
        );
      await button("Добавить ключи").click();
      await page.getByRole("status").waitFor();
      await page.getByLabel("Исключить страны").fill("RU");
      await page.getByLabel("Исключить по названию").fill("lte");
      await button("Сохранить правила").click();
      await page.getByRole("status").waitFor();
      await button("Серверы").click();
      await page.getByText("FR Paris", { exact: true }).waitFor();
      await page
        .getByLabel("Транспорт", { exact: true })
        .selectOption("xhttp · stream-up");
      assert.equal(await page.locator(".node").count(), 1);
      await page.getByText("XMUX", { exact: true }).waitFor();
      await button("Сбросить").click();
      assert.equal(cli("list").outbounds, 2);
      assert.equal(
        await page.getByRole("switch", { checked: true }).count(),
        2,
      );
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      const search = page.getByLabel("Поиск сервера");
      await search.fill("berlin");
      assert.equal(await page.locator("details").count(), 1);
      await search.fill("zzzzz");
      await button("Сбросить поиск").click();
      page.on("dialog", (dialog) => dialog.accept());
      await button("Диагностика").click();
      await button("Журналы").click();
      await page.getByText(/Media · TCP\/443 → iface-wg0/).waitFor();
      await page.getByText("sing-box stop").waitFor();
      await page.getByText(/Media · Резерв · abc12345/).waitFor();
      await page.locator("pre").filter({ hasText: "· TLS" }).first().waitFor();
      await button("Диагностика").click();
      await page
        .locator(".diag div")
        .filter({ hasText: "dnsmasq → AdGuard Home" })
        .locator('b[data-error="true"]')
        .waitFor();
      await page.getByText("Счётчики DNS", { exact: false }).click();
      await page.getByText(/141 · 27 · 3/).waitFor();
      await button("Выключить Veyra").click();
      await button("Включить Veyra").click();
      await button("Серверы").click();
      const boot = page.getByRole("switch", { name: "Автозапуск Veyra" });
      await boot.click();
      await page.locator(".boot[aria-checked=true]").waitFor();
      await button("Закрепить DE Berlin").click();
      await button("Открепить DE Berlin").waitFor();
      await page.locator(".live strong", { hasText: "DE Berlin" }).waitFor();
      assert(await button("Проверить FR Paris").isEnabled());
      await button("Проверить все").click();
      await page.getByText("172 мс").nth(1).waitFor();
      await page.getByLabel("Сервис проверки").selectOption("github");
      await button("Проверить все").click();
      await page.getByText("github · HTTP 401").first().waitFor();
      await page.getByLabel("Сервис проверки").selectOption("");
      assert.equal(cli("list").outbounds, 1);
      await page.getByText("Включить автовыбор").waitFor();
      if (width === 390) await page.evaluate(() => { window.coldPin = true; });
      await button("Автовыбор").click();
      await page.getByText("Автовыбор включён").waitFor();
      await button("Закрепить DE Berlin").waitFor();
      await page.getByLabel("Все страны").selectOption("DE");
      assert.equal(await page.locator(".node").count(), 1);
      await button("Сбросить").click();
      await button("Настройки").click();
      await page.getByLabel("Интервал проверок LAN, с").selectOption("15");
      await page.getByLabel("Проверка групп Xray").selectOption("1");
      await page.getByLabel("Удержание доступного сервера").selectOption("15");
      await page.getByLabel("Профиль автовыбора").selectOption("5");
      await page.getByLabel("Вес разброса, %").selectOption("150");
      const preflight = page.getByLabel("Проверять новые серверы подписок");
      await preflight.check();
      const autoPool = page.getByLabel("Обновлять пул по расписанию");
      assert.equal(await autoPool.isChecked(), false);
      await autoPool.check();
      await page.getByText(/Старые серверы останутся в памяти/).waitFor();
      await page.getByLabel("Домены Auto Detect").fill("750");
      await button("Сохранить настройки").click();
      await page.getByText(/Сохранено в UCI/).waitFor();
      assert(await preflight.isChecked());
      assert(await autoPool.isChecked());
      assert.equal(await page.getByLabel("Домены Auto Detect").inputValue(), "750");
      assert.equal(
        await page.getByLabel("Удержание доступного сервера").inputValue(),
        "15",
      );
      await button("Серверы").click();
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      if (process.env.PREVIEW)
        await page.screenshot({
          path: process.env.PREVIEW + "-" + width + ".png",
        });
      await page.getByRole("switch", { name: "DE Berlin" }).click();
      await page.getByRole("status").waitFor();
      assert.equal(cli("list").outbounds, 1);
      await button("Маршруты").click();
      await page.getByText("sample.example.org", { exact: true }).waitFor();
      const autoSearch = page.getByLabel("Поиск Auto Detect");
      await autoSearch.fill("AUTO49");
      await page.getByText("auto49.example.org", { exact: true }).waitFor();
      await autoSearch.fill("sample");
      const proxyDraft = page.getByLabel("Через прокси · домены и поддомены");
      const directDraft = page.getByLabel("Напрямую · домены");
      await proxyDraft.fill("existing.example.org");
      await button("Через прокси · sample.example.org").click();
      assert.equal(
        await proxyDraft.inputValue(),
        "existing.example.org\nsample.example.org",
      );
      assert.equal(await button("Напрямую · sample.example.org").count(), 0);
      await proxyDraft.fill("*.SAMPLE.example.org");
      assert.equal(
        await button("Через прокси · sample.example.org").count(),
        0,
      );
      await proxyDraft.fill("");
      await button("Напрямую · sample.example.org").click();
      assert.equal(await directDraft.inputValue(), "sample.example.org");
      await directDraft.fill("");
      await button("Списки").click();
      await page.getByText(/Списки по HTTPS/).click();
      const preset = page.getByLabel("Geo-Aggregator");
      await preset.selectOption("youtube");
      assert.equal(await page.getByLabel("Имя HTTPS-списка").inputValue(), "GA-youtube");
      assert.equal(await page.getByLabel("HTTPS URL").inputValue(), "https://ground-zerro.github.io/Geo-Aggregator/source/y/youtube.txt");
      await preset.selectOption("");
      assert.equal(await page.getByLabel("HTTPS URL").inputValue(), "");
      await page.getByLabel("Добавить файл").setInputFiles({
        name: "mixed.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("# list\nexample.org\n192.0.2.0/24\nexample.org"),
      });
      await button("Маршруты").click();
      await page.getByText("GeoSite · GeoIP").click();
      assert(await page.locator(".geoAssets button").nth(1).isDisabled());
      assert(await page.locator(".geoAssets button").first().isEnabled());
      const geoDomains = page.getByLabel("Через прокси · домены и поддомены");
      const youtube = page.getByRole("checkbox", {
        name: "YouTube",
        exact: true,
      });
      await geoDomains.fill("example.org, GEOSITE:YouTube geosite:youtube");
      assert(await youtube.isChecked());
      await youtube.uncheck();
      assert.equal(await geoDomains.inputValue(), "example.org");
      await youtube.check();
      assert.equal(
        await geoDomains.inputValue(),
        "example.org\ngeosite:youtube",
      );
      await geoDomains.fill("");
      const de = page.getByRole("checkbox", { name: "DE", exact: true });
      const warning = page.getByText(/отключают гибридный режим/);
      await de.check();
      await warning.waitFor();
      await de.uncheck();
      await warning.waitFor({ state: "hidden" });
      await button("Устройства").click();
      await page.getByText(/Устройства DHCP/).click();
      await page.getByText(/Текущий час · 1.00 MiB · 7 дней · 7.00 MiB/).waitFor();
      await page.getByText(/Учтено за 24 ч · 3.00 MiB/).waitFor();
      await page
        .getByLabel("Маршрут 192.168.1.9")
        .selectOption("bypass_devices");
      await button("Списки").click();
      await page
        .locator(".routeFile summary")
        .filter({ hasText: "mixed.txt" })
        .click();

      const toggleList = page.getByRole("switch", { name: "mixed.txt" });
      await toggleList.click();
      await toggleList.click();
      await page.getByLabel("Поиск по спискам").fill("example.org");
      await page.locator(".routeFile pre").waitFor();
      await page.getByLabel("Поиск по спискам").fill("");
      await button("Маршруты").click();
      await page
        .getByLabel("Через прокси · домены и поддомены")
        .fill("manual.example\n*.manual.example\ncdn.example.org");
      await page.getByLabel("Блокировать · домены").fill("ads.example.org");
      await button("Группы").click();
      await button("Добавить группу").click();
      await page.getByLabel("Название группы").fill("Media");
      await page.getByLabel("Балансировка").selectOption("roundRobin");
      await page.locator(".groups").getByLabel("mixed.txt").check();
      await page
        .locator(".groups")
        .getByLabel(/FR Paris/)
        .check();
      await button("Добавить группу").click();
      const backup = page.locator(".groups details").last();
      await backup.getByLabel("Название группы").fill("Backup");
      await backup.getByLabel(/FR Paris/).check();
      await backup.getByLabel("Балансировка").selectOption("leastLoad");
      await page.getByLabel("Резервная группа").first().selectOption("Backup");
      assert(await backup.getByText("Убрать группу").isDisabled());
      assert.equal(await page.getByLabel("Резервная группа").count(), 1);
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      const direct = page.getByLabel("Разрешить прямой выход для всех групп");
      assert(!(await direct.isChecked()));
      await direct.check();
      await page.getByText(/Сайты увидят/).waitFor();
      const media = page.locator(".groups details").first();
      await media.getByLabel("DNS для доменов группы").selectOption("google-doh");
      await media.getByLabel("Поиск в группе").fill("Paris");
      await media.getByText("↓ Снизить приоритет").click();
      assert.equal(
        await backup.getByLabel("Поиск в группе").inputValue(),
        "Paris",
      );
      await backup.getByText("↑ Поднять приоритет").click();
      await button("Проверить пересечения").click();
      const pair = page
        .locator(".auditPair")
        .filter({ hasText: "cdn.example.org" });
      await pair.getByText("example.org · mixed.txt · Media").waitFor();
      const filter = page.getByLabel("Поиск по пересечениям");
      await filter.fill("unmatched");
      await page.getByText("Совпадений нет", { exact: true }).waitFor();
      await filter.fill("MIXED.txt");
      assert.equal(await pair.count(), 1);
      await button("Маршруты").click();
      await page
        .getByLabel("Блокировать · домены")
        .fill("ads.example.org\ncdn.example.org");
      assert.equal(await pair.count(), 0);
      await button("Проверить пересечения").click();
      await page
        .locator(".auditPair")
        .getByText("cdn.example.org · Блокировка")
        .first()
        .waitFor();
      await page.getByLabel("Блокировать · домены").fill("ads.example.org");
      await button("Списки").click();
      await page.getByLabel("Добавить файл").setInputFiles({
        name: "work.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("office.example\n192.0.2.2"),
      });
      const work = page.locator("details.routeFile").filter({
        has: page.getByRole("switch", {
          name: "work.txt",
          includeHidden: true,
        }),
      });
      await work.locator("summary").click();
      await work.getByLabel("Выход для списка").selectOption("wg0");
      assert.equal(
        await page.locator(".groups").getByLabel("work.txt").count(),
        0,
      );
      await button("Проверить пересечения").click();
      await page
        .locator(".auditPair")
        .getByText("192.0.2.2 · work.txt · Интерфейс · wg0")
        .waitFor();
      const compare = button("Сравнить с сохранёнными");
      await compare.click();
      const diff = compare.locator("..").locator("pre");
      const lines = await diff.innerText();
      assert.equal(lines.match(/manual\.example/g)?.length, 1);
      assert(lines.includes("work.txt · #1 wg0"));
      assert(lines.includes("Media") || lines.includes("Backup"));
      await button("Группы").click();
      await direct.uncheck();
      assert.equal(await diff.count(), 0);
      await direct.check();
      await button("Сохранить и применить без перезапуска").click();
      await page.getByText(/Применено без перезапуска/).waitFor();
      await page.getByRole("status").waitFor();
      await compare.click();
      await page.getByText("Добавлено +0 · Удалено −0").waitFor();
      await button("Маршруты").click();
      const domains = page.getByLabel("Через прокси · домены и поддомены");
      await domains.fill("cdn.example.org");
      await compare.click();
      assert.equal(
        await diff.innerText(),
        "− Через прокси · домены и поддомены · manual.example",
      );
      await domains.fill("manual.example\ncdn.example.org");
      assert.deepEqual(cli("list").routes.bypass_devices, ["192.168.1.9"]);
      assert.equal(cli("list").routes.group_fail_open, true);
      assert.equal(cli("list").routes.groups[0].resolver, "google-doh");
      assert.equal(cli("list").routes.groups[0].reserve, "Backup");
      assert.deepEqual(cli("list").routes.groups[1].lists, []);
      assert.equal(cli("list").routes.groups[1].strategy, "leastLoad");
      assert.equal(cli("list").routes.groups[0].strategy, "roundRobin");
      assert.deepEqual(cli("list").routes.groups[0].lists, ["mixed.txt"]);
      assert.deepEqual(cli("list").routes.lists, [
        {
          name: "mixed.txt",
          proxy: ["example.org"],
          networks: ["192.0.2.0/24"],
        },
        {
          name: "work.txt",
          interface: "wg0",
          proxy: ["office.example"],
          networks: ["192.0.2.2"],
        },
      ]);
      assert.deepEqual(cli("list").routes.proxy, [
        "manual.example",
        "cdn.example.org",
      ]);
      assert.deepEqual(cli("list").routes.block, ["ads.example.org"]);
      await button("Журналы").click();
      await button("office.example").click();
      await page.locator("output", { hasText: "Интерфейс · wg0" }).waitFor();
      assert.equal(
        await page.getByLabel("Домен или IP").inputValue(),
        "office.example",
      );
      await page.locator("output", { hasText: "Интерфейс · wg0" }).waitFor();
      await page.evaluate(() => {
        const request = window.veyraRequest;
        window.veyraRequest = async (action, args) => {
          if (action === "compare")
            return { comparison: { direct: "HTTP 403", proxy: "HTTP 200" } };
          if (action === "inspect" && args.dns) {
            if (args.resolver === "google-dot")
              return {
                saved: { tag: "direct", rule: 1 },
                aliases: null,
                dnsError: "SERVFAIL",
              };

            const result = await request(action, { ...args, dns: false });
            return {
              ...result,
              dnsMs: 42,
              addressCount: 2,
              addresses: [
                { name: "192.0.2.5", ttl: 120, saved: result.saved },
                { name: "192.0.2.6", ttl: 0, saved: result.saved },
              ],
              aliases: [
                {
                  name: "edge.example.org",
                  saved: result.saved,
                  active: {
                    rule: 1,
                    kind: "domain",
                    tag: "block",
                    value: "edge.example.org",
                  },
                },
              ],
            };
          }
          if (action === "reset-flow") {
            if (args.token !== "synthetic" || !args.confirm) throw Error("invalid reset");
            return {reset: true};
          }
          const result = await request(action, args);
          if (action === "inspect") {
            const node = (await request("list", {})).nodes.find(
              (n) => n.name === "FR Paris",
            );
            result.observed = [
              {id: 41, age: 3, network: "TCP", port: 8443, tag: "node-" + node.id, egress: "wan1"},
              {id: 42, age: 2, network: "TCP", port: 443, tag: "node-" + node.id},
              {id: 43, age: 1, network: "TCP", port: 443, tag: "direct", egress: "wan0", resetToken: "synthetic"},
            ];
            result.active = {
              ...result.saved,
              shadowed: [],
              strategy: "leastPing",
              reserve: true,
              resolved: "node-" + node.id,
            };
          }
          return result;
        };
      });
      await page.getByLabel("Домен или IP").fill("cdn.example.org");
      await button("Проверить маршрут").click();
      await page.locator("output", { hasText: "Media" }).waitFor();
      await page.locator("output", { hasText: "Резерв · FR Paris" }).waitFor();
      await page.getByText("TCP/443 → FR Paris", {exact:false}).waitFor();
      await page.getByText("Интерфейс TCP SYN · wan0").waitFor();
      await page.getByText("TCP SYN туннеля · wan1").waitFor();
      assert.equal(await button("Прервать TCP #41").count(), 0);
      await page.getByText("Интерфейс не подтверждён").waitFor();
      page.removeAllListeners("dialog");
      let resetDialog = 0;
      page.on("dialog", dialog => {
        resetDialog += 1;
        return resetDialog === 1 ? dialog.dismiss() : dialog.accept();
      });
      await button("Прервать TCP #43").click();
      await button("Прервать TCP #43").click();
      await page.getByText("Соединение #43 прервано.").waitFor();
      assert.equal(await button("Прервать TCP #43").count(), 0);
      await page.getByText("Перекрытые правила", { exact: false }).click();
      await page
        .locator("output details div", { hasText: "cdn.example.org" })
        .waitFor();
      await button("Проверить с DNS").click();
      await page
        .locator(".aliasRule")
        .filter({ hasText: "edge.example.org" })
        .filter({ hasText: "Блокировка" })
        .waitFor();
      await page.getByText(/192.0.2.6 · TTL истёк/).waitFor();
      assert.equal(await page.getByText(/Общий IP у нескольких/).count(), 0);
      const history = page.locator(".dnsHistory");
      await history.locator("summary").click();
      assert.equal(await history.locator("li").count(), 0);
      await button("Включить историю").click();
      await page.getByLabel("Домен или IP").fill("second.example.org");
      await button("Проверить с DNS").click();
      await page.getByText(/Общий IP у нескольких/).waitFor();
      const entry = await history.locator("li").innerText();
      assert.match(entry, /A: 2 · CNAME: 1/);
      assert.doesNotMatch(entry, /example|192\.0\.2/);
      await button("Выключить и очистить").click();
      assert.equal(await history.locator("li").count(), 0);
      const resolver = page.getByLabel("DNS для проверки");
      assert.equal(await resolver.inputValue(), "router");
      await resolver.selectOption("google-dot");
      await page.getByText(/Выбор действует один раз/).waitFor();
      await button("Проверить с DNS").click();
      await page.locator("output", { hasText: "SERVFAIL" }).waitFor();
      assert.equal(await resolver.inputValue(), "router");
      await page.getByText("Доступность DNS-серверов").click();
      await button("Проверить DNS-серверы").click();
      await page.locator(".resolverHealth").getByText("Google · DoT · SERVFAIL").waitFor();
      assert.equal(await page.locator(".resolverHealth [aria-live] > div").count(), 7);
      await page.getByText("Сравнить доступность HTTPS").click();
      await button("Сравнить HTTPS").click();
      await page
        .locator("output", { hasText: "HTTP 403" })
        .filter({ hasText: "HTTP 200" })
        .waitFor();
      await page.evaluate(() => {
        const original = window.veyraRequest;
        window.veyraRequest = (action, data) => action === "compare"
          ? Promise.resolve({ comparison: { direct: "HTTP 403", proxy: "HTTP 403" } })
          : original(action, data);
      });
      await button("Сравнить HTTPS").click();
      await page.getByText(/Оба маршрута получили отказ/).waitFor();
      await page.evaluate(() =>
        sessionStorage.setItem(
          "veyra:traffic",
          JSON.stringify({
            time: Date.now(),
            value: { bytes: 4411200, time: Date.now(), rates: [10, 20, 5] },
          }),
        ),
      );
      await page.route(panel, async (route) =>
        route.fulfill({
          contentType: "text/html",
          body: (await Bun.file("dist/index.html").text()).replace(
            'lang="ru"',
            'lang="en"',
          ),
        }),
      );
      await page.reload();
      await showServers();
      await button("Servers").waitFor();
      await page.getByText("Awaiting second check", {exact:false}).waitFor();
      await page.getByText("Score (lower is better) · 61.08").waitFor();
      await page.getByText("172 ms").first().waitFor();
      assert.equal(
        await page.getByLabel("Sort", { exact: true }).inputValue(),
        "ms",
      );
      await page.locator(".trend polyline").waitFor();
      await page.addStyleTag({
        content: ":root{--mavxa-accent:rgb(23, 100, 54)}",
      });
      assert.equal(
        await page
          .locator(".brand rect")
          .evaluate((el) => getComputedStyle(el).fill),
        "rgb(23, 100, 54)",
      );
      assert(
        await page
          .locator("img.country")
          .first()
          .evaluate((img) => img.naturalWidth > 0),
      );
      await button("Favorite FR Paris").click();
      await page.locator("summary", { hasText: "Favorites" }).waitFor();
      for (const section of ["DNS", "Settings"]) {
        await button(section).click();
        const form = page.locator(".workspace > fieldset > form.settings");
        await form.waitFor();
        const gap = await form.evaluate((el) => {
          const parent = el.parentElement.getBoundingClientRect();
          const rect = el.getBoundingClientRect();
          return Math.max(Math.abs(parent.left - rect.left), Math.abs(rect.right - parent.right));
        });
        assert(gap <= 1, section + " should fill the available width at " + width);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }
      const resource = page.getByLabel("Resource profile");
      assert.equal(await resource.inputValue(), "-1");
      const suggested = width <= 390 ? "Economy" : width === 768 ? "Balanced" : width === 1440 ? "Full" : "Performance";
      assert((await resource.textContent()).includes(suggested + " · suggested"));
      await resource.selectOption("3");
      assert.equal(await page.getByLabel("Parallel checks").inputValue(), "10");
      assert.equal(await page.getByLabel("Samples per server").inputValue(), "12");
      await resource.selectOption("2");
      assert.equal(await page.getByLabel("Parallel checks").inputValue(), "3");
      assert.equal(await page.getByLabel("Samples per server").inputValue(), "5");
      await page.getByLabel("Samples per server").fill("7");
      assert.equal(await resource.inputValue(), "-1");
      const outage = page.getByRole("switch", {name: /Block intercepted traffic/});
      await page.getByRole("switch", {name: /Apply scheduled pool updates/}).waitFor();
      assert.equal(await outage.isChecked(), false);
      await outage.click();
      await page.getByText(/Stopping Veyra or removing/).waitFor();
      await outage.click();
      await page.getByRole("switch", { name: /Auto Detect/ }).click();
      await page.getByText(/cookie-free HTTPS/).waitFor();
      await page.getByRole("switch", { name: /Hybrid interception/ }).click();
      await page.getByText(/Xray inspects TCP/).waitFor();
      const pool = page.getByLabel("Automatic server pool");
      for (const mode of ["prefer", "only", "all"]) {
        await pool.selectOption(mode);
        await page.waitForFunction(
          (mode) =>
            document.querySelector(".settings select")?.value === mode &&
            !document.querySelector("fieldset").disabled,
          mode,
        );
        assert.equal(cli("list").favoriteMode, mode);
      }
      await button("Servers").click();
      await page.getByLabel("State", { exact: true }).selectOption("favorite");
      assert.equal(await page.locator(".node").count(), 1);
      await page.locator("summary").first().click();
      await page.waitForFunction(() =>
        localStorage.getItem("veyra:pref:closed")?.includes("@favorites"),
      );
      await page.reload();
      await showServers();
      await page.locator("summary").first().waitFor();
      assert.equal(await page.locator("details[open]").count(), 0);
      assert.equal(
        await page.getByLabel("State", { exact: true }).inputValue(),
        "favorite",
      );
      assert.equal(await page.locator(".star[aria-pressed=true]").count(), 1);
      // Simulate an older Veyra snapshot with a stale star after a feed rotation.
      const oldId = seed.nodes[0].id;
      const before = cli("list");
      cli("favorites", { mode: "all", ids: [...before.favorites, oldId] });
      const rotated = cli("import", {
        name: "Primary",
        body: [
          link(2, "RU Moscow"),
          link(9, "DE Berlin"),
          link(3, "LTE Helsinki"),
        ].join("\n"),
      });
      const newId = rotated.nodes.find((n) => n.name === "DE Berlin").id;
      assert(rotated.favorites.includes(newId));
      assert(!rotated.favorites.includes(oldId));
      const file = resolve(state, "catalog.json");
      const snapshot = JSON.parse(readFileSync(file, "utf8"));
      snapshot.favorites = [...before.favorites, oldId];
      writeFileSync(file, JSON.stringify(snapshot));
      await page.reload();
      await showServers();
      await button("Restore favorites").click();
      await page
        .getByText("Favorites missing from catalog", { exact: false })
        .waitFor({ state: "detached" });
      assert.deepEqual(cli("list").favorites, rotated.favorites);
      assert.deepEqual(cli("list").nodes, rotated.nodes);
      await page.locator("summary", {hasText:"Favorites"}).first().click();
      const berlinSwitch=page.getByRole("switch",{name:"DE Berlin",exact:true}).first();
      // The controlled switch reflects the saved catalog after the RPC returns.
      async function setBerlinEnabled(enabled) {
        if (await berlinSwitch.isChecked() !== enabled) await berlinSwitch.click();
        await berlinSwitch.and(page.locator(enabled ? ":checked:enabled" : ":not(:checked):enabled")).waitFor();
        assert.equal(cli("list").nodes.find(n => n.id === newId).enabled, enabled);
      }
      await setBerlinEnabled(true);
      await button("Connection DE Berlin").first().click();
      const dialog=page.getByRole("dialog");
      await dialog.getByLabel("TLS fingerprint").selectOption("chrome");
      await dialog.getByLabel("Mux concurrency").selectOption("4");
      const fragment = dialog.getByRole("checkbox",{name:"Fragment TLS ClientHello"});
      await fragment.check();
      assert(await dialog.getByLabel("First hop").isDisabled());
      await fragment.uncheck();
      await dialog.getByLabel("First hop").selectOption({index:1});
      assert(await fragment.isDisabled());
      assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
      await button("Save connection").click();
      await dialog.waitFor({state:"detached"});
      const configured = cli("list").nodes.find(n=>n.name==="DE Berlin");
      assert(configured.options.via && configured.options.fingerprint==="chrome" && configured.options.mux===4);
      await setBerlinEnabled(false);
      await button("Connection DE Berlin").first().click();
      assert.equal(await dialog.getByRole("button", { name: "Save connection" }).count(), 0);
      await button("Use profile defaults").click();
      await dialog.waitFor({state:"detached"});
      assert(!cli("list").nodes.find(n=>n.name==="DE Berlin").options);
      await setBerlinEnabled(true);
      await button("Subscriptions").click();
      await page.getByLabel("Keys", { exact: true }).waitFor();
      assert.equal(await page.getByText(/Use HTTPS to enter/).count(), 0);
      await button("Add another subscription").click();
      const inputs = page.getByLabel("Subscription URL", {exact:true});
      const names = page.getByLabel("Name", {exact:true});
      for (let i=0;i<2;i++) {
        await names.nth(i).fill(i ? "B" : "A");
        await inputs.nth(i).fill("https://example.org/mock-a");
      }
      await button("Add subscriptions · 2").click();
      await page.getByText(/Use distinct HTTPS/).waitFor();
      assert.deepEqual(attempts, []);
      await inputs.nth(1).fill("https://example.org/mock-b");
      await button("Add subscriptions · 2").click();
      await page.getByText("A · added").waitFor();
      await inputs.nth(1).waitFor({state:"detached"});
      assert.equal(await inputs.count(),1);
      assert.equal(await names.first().inputValue(),"B");
      assert.equal(await inputs.first().inputValue(),"https://example.org/mock-b");
      assert.equal(await inputs.first().getAttribute("type"),"password");
      await button("Add subscription").click();
      await page.getByText("B · added").waitFor();
      assert.deepEqual(attempts,["A","B","B"]);
      assert.equal(await inputs.first().inputValue(),"");
      assert(!await page.locator("body").innerText().then(s=>s.includes("mock-")));
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      if (width === 1440) {
        await button("Settings").click();
        await page.getByLabel("Veyra language").selectOption("ru");
        await page.locator(".shell[lang=ru]").waitFor();
        await button("Настройки").click();
        await page.getByLabel("Язык Veyra").selectOption("auto");
        await page.locator(".shell[lang=en]").waitFor();
      }
      await page.close();
      console.log(width, "ok");
    } finally {
      rmSync(state, { recursive: true, force: true });
    }
  }
} finally {
  await browser.close();
}
