import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
const dir = mkdtempSync(join(tmpdir(), "veyra-pages-"));
try {
  function cli(action, r = {}) {
    const input = JSON.stringify(r);
    assert(Buffer.byteLength(input) < 131072);
    const p = spawnSync("../backend/target/debug/veyra", [action], {
      input,
      encoding: "utf8",
      env: {
        ...process.env,
        TMPDIR: dir,
        VEYRA_DIR: dir,
        VEYRA_RUN: join(dir, "run"),
      },
    });
    assert(p.stdout.length < 131072);
    return JSON.parse(p.stdout);
  }
  cli("add", { links: "trojan://synthetic@example.org:443" });
  const app = {};
  const rpc = {
    declare:
      ({ method }) =>
      (arg) =>
        method === "status"
          ? cli("ui-list", { page: arg })
          : cli("ui-rpc", { payload: arg }),
  };
  new Function(
    "view",
    "rpc",
    "window",
    "E",
    "L",
    readFileSync("../packages/view.js", "utf8"),
  )({ extend: (v) => v }, rpc, app, () => {}, { resource: () => "" }).render();
  const old = await app.veyraRequest("list");
  const n = Number(process.env.ROUTE_COUNT || 8500);
  const proxy = Array.from(
    { length: n },
    (_, i) => "host-" + i + ".example.org",
  );
  const routes = { lists: [{ name: "Тест 🌍", proxy, networks: [] }] };
  const saved = await app.veyraRequest("routes", {
    routes,
    routeVersion: old.routeVersion,
  });
  assert.equal(saved.error, undefined);
  assert.deepEqual(saved.routes.lists[0].proxy, proxy);
  const loaded = await app.veyraRequest("list");
  assert.deepEqual(saved.routes, loaded.routes);
  assert.equal(loaded.routes.lists[0].name, "Тест 🌍");
  assert.equal(
    (
      await app.veyraRequest("routes", {
        routes,
        routeVersion: old.routeVersion,
      })
    ).error,
    "state changed",
  );
  assert.equal(
    cli("ui-list", {
      page: JSON.stringify({ routeVersion: old.routeVersion, offset: 0 }),
    }).error,
    "state changed",
  );
  const upload = (args) =>
    cli("ui-rpc", {
      payload: JSON.stringify({
        action: "route-upload",
        chunk: btoa("abcd"),
        ...args,
      }),
    });
  const { token } = upload({ offset: 0 });
  assert(token);
  assert.equal(upload({ offset: 8, token }).error, "busy");
  assert.equal(upload({ offset: 4, token: "wrong" }).error, "busy");
  assert.equal(upload({ offset: 4194304, token }).error, "route limit");
  assert.equal(
    (await app.veyraRequest("list")).routeVersion,
    saved.routeVersion,
  );
  console.log(n, "routes round trip OK");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
