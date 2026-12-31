"""Offline primary failure and recovery through three Shadowsocks endpoints."""

import socket, sys, os, json, threading, subprocess as sp, time, tempfile, pathlib, http.server
from contextlib import contextmanager

if len(sys.argv) == 1:
    os.execvp(
        "unshare",
        [
            "unshare",
            "-Urnm",
            "--",
            sys.executable,
            __file__,
            os.readlink("/proc/self/ns/net"),
            os.readlink("/proc/self/ns/mnt"),
        ],
    )
if (
    sys.argv[1] == os.readlink("/proc/self/ns/net")
    or sys.argv[2] == os.readlink("/proc/self/ns/mnt")
    or sp.check_output(["ip", "-o", "link"]).count(b"\n") != 1
):
    raise RuntimeError("expected isolated namespace")
sp.run(["ip", "link", "set", "lo", "up"], check=True)
sp.run(["ip", "addr", "add", "1.1.1.1/32", "dev", "lo"], check=True)
cli = pathlib.Path(__file__).resolve().parents[1] / "backend/target/debug/veyra"


def call(cmd, **args):
    result = sp.run([cli,cmd], input=json.dumps(args), text=True, stdout=sp.PIPE)
    assert result.returncode == 0, (cmd, json.loads(result.stdout).get("error"))
    return json.loads(result.stdout)


@contextmanager
def traced():
    env = dict(os.environ, VEYRA_TRACE="1", VEYRA_DETECT="0")
    with sp.Popen([cli,"watch"], stdin=sp.PIPE,env=env) as watch:
        with sp.Popen(["xray","run","-config","test.json"],stdout=watch.stdin) as client:
            try:
                time.sleep(.4)
                assert client.poll() is None
                yield client
            finally:
                client.terminate()
                client.wait()
                watch.stdin.close()
                watch.wait(timeout=5)


@contextmanager
def run(*cmd):
    p = sp.Popen(cmd, stdout=sp.DEVNULL)
    try:
        time.sleep(0.4)
        assert p.poll() is None
        yield p
    finally:
        p.terminate()
        p.wait()


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/health":
            if outage == "all" or (
                outage == "primary" and self.server.server_port == 18081
            ):
                self.connection.close()
                return
            self.send_response(204)
            self.end_headers()
            return
        self.send_response(200)
        self.end_headers()
        self.wfile.write(str(self.server.server_port).encode())

    def log_message(self, *a):
        pass


with tempfile.TemporaryDirectory() as d:
    os.chdir(d)
    os.environ.update(VEYRA_DIR=d + "/db", VEYRA_RUN=d + "/run")
    server = dict(inbounds=[], outbounds=[], routing=dict(rules=[]))
    for port in [18080, 18081, 18082, 18083]:
        web = http.server.ThreadingHTTPServer(("1.1.1.1", port), Handler)
        threading.Thread(target=web.serve_forever, daemon=True).start()
        if port == 18080:
            continue
        name = str(port)
        server["inbounds"].append(
            dict(
                listen="127.0.0.1",
                port=port + 1000,
                protocol="shadowsocks",
                tag="in" + name,
                settings=dict(method="aes-256-gcm", password="demo"),
            )
        )
        server["outbounds"].append(
            dict(
                protocol="freedom",
                tag="out" + name,
                settings=dict(redirect="1.1.1.1:" + name),
            )
        )
        server["routing"]["rules"].append(
            dict(type="field", inboundTag=["in" + name], outboundTag="out" + name)
        )
    pathlib.Path("ss.json").write_text(json.dumps(server))
    rows = call(
        "add",
        links="\n".join(
            f"ss://YWVzLTI1Ni1nY206ZGVtbw@127.0.0.1:{19081 + i}#{name}"
            for i, name in enumerate(["first", "second", "third"])
        ),
    )["nodes"]
    lists = [
        dict(name=n["name"], proxy=[n["name"] + ".example"], networks=[]) for n in rows
    ]
    groups = [
        dict(
            name=n["name"],
            lists=[n["name"]],
            members=[n["id"]],
            strategy=os.getenv("TEST_STRATEGY", "leastPing"),
        )
        for n in rows
    ]
    groups[0]["reserve"] = "second"
    groups[1]["members"].append(rows[2]["id"])
    direct = os.getenv("TEST_DIRECT") == "1"
    call("routes", routes=dict(lists=lists, groups=groups, group_fail_open=direct))
    outage = "none"
    os.environ["VEYRA_STABLE"] = "1"
    os.environ["VEYRA_HEALTH_MINUTES"] = "1"
    with run("xray", "run", "-config", "ss.json"):
        with run(cli, "run"):
            c = json.loads(pathlib.Path("run/active.json").read_text())
        c["inbounds"].append(
            dict(
                tag="lan",
                protocol="socks",
                port=10810,
                listen="127.0.0.1",
                settings={"auth": "noauth"},
                sniffing=dict(enabled=True, destOverride=["http"], routeOnly=True),
            )
        )
        assert c["observatory"]["probeInterval"] == "1m"
        c["observatory"].update(
            probeURL="http://1.1.1.1/health", probeInterval="1s", enableConcurrency=True
        )

        c["log"]={"loglevel":"info"}
        pathlib.Path("run/active.json").write_text(json.dumps(c))
        pathlib.Path("test.json").write_text(json.dumps(c))
        with traced() as client:
            pathlib.Path("run/pid").write_text(str(client.pid))
            changes = []
            for outage, expected in [
                ("none", ["18081"]),
                ("primary", ["18082", "18083"]),
                ("all", ["18080" if direct else ""]),
                ("none", ["18081"]),
            ]:
                for attempt in range(10):
                    time.sleep(1)
                    r = sp.run(
                        [
                            "curl",
                            "-qs",
                            "--max-time",
                            "2",
                            "--noproxy",
                            "",
                            "--proxy",
                            "socks5h://127.0.0.1:10810",
                            "-H",
                            "Host: first.example",
                            "http://1.1.1.1:18080/",
                        ],
                        capture_output=True,
                        text=True,
                    )
                    assert direct or r.stdout != "18080", "unexpected direct egress"
                    if r.stdout in expected and (r.stdout or r.returncode):
                        break
                else:
                    raise AssertionError((outage, r.stdout))
                observed = call("decisions")
                assert observed and observed[0]["policy"] == "first", observed
                chosen = observed[0]["tag"]
                if outage == "none":
                    assert chosen == "node-" + rows[0]["id"], observed
                elif outage == "primary":
                    assert observed[0]["reserve"] and chosen == "node-" + rows[int(r.stdout)-18081]["id"], observed
                else:
                    assert chosen == ("direct" if direct else "block"), observed
                assert ".example" not in json.dumps(observed)
                live = call("inspect", target="first.example")["active"]
                if groups[0]["strategy"] in ("random", "roundRobin"):
                    assert (
                        live["strategy"] == groups[0]["strategy"]
                        and "candidates" not in live
                    )
                elif outage == "none":
                    assert live["candidates"] == [rows[0]["id"]], live
                elif outage == "primary":
                    assert live["reserve"] and set(live["candidates"]) <= set(
                        groups[1]["members"]
                    ), live
                else:
                    assert live["resolved"] == ("direct" if direct else "block"), live
                call("sample-groups")
                log = pathlib.Path("run/group-events.json")
                if groups[0]["strategy"] in ("random", "roundRobin"):
                    assert not log.exists()
                else:
                    changes.append({"none":"primary", "primary":"reserve",
                                    "all":"direct" if direct else "block"}[outage])
                    entries = json.loads(log.read_text())
                    assert [e["decision"]["state"] for e in reversed(entries)
                            if e["group"] == "first"] == changes, entries
                    assert ".example" not in log.read_text()
                    if outage == "none":
                        call("sample-groups")
                        assert json.loads(log.read_text()) == entries
                print("outage", outage, "via", r.stdout or "blocked")

            # Exercise the same classifier refresh as a live TProxy instance.
            sp.run(["nft","-f","-"],input=b"add table inet veyra\nadd chain inet veyra classify\n",check=True)
            pathlib.Path("run/hybrid").touch()
            def classifier():
                return sp.check_output(["nft","list","chain","inet","veyra","classify"])
            assert call("routes",routes=dict(networks=["198.51.100.0/24"]),live=True)["live"]
            assert b"198.51.100.0/24" in classifier()
            assert call("guard-result",token=pathlib.Path("run/routing.pending").read_text(),ok=False)["ok"]
            assert b"198.51.100.0/24" not in classifier() and b"443" in classifier()
            assert call("routes",routes=dict(lists=lists,groups=groups,group_fail_open=direct),live=True)["live"]
            print("Hybrid filter live reload and rollback OK")
            request = [*r.args, "--max-time", "6"]

            with socket.create_connection(("127.0.0.1", 10810), timeout=15) as sock:
                sock.sendall(b"\x05\x01\x00")
                assert sock.recv(2, socket.MSG_WAITALL) == b"\x05\x00"
                sock.sendall(b"\x05\x01\x00\x01\x01\x01\x01\x01" + (18080).to_bytes(2, "big"))
                assert sock.recv(10, socket.MSG_WAITALL)[:2] == b"\x05\x00"
                sock.sendall(b"GET / HTTP/1.1\r\nHost: direct.example\r\n")
                time.sleep(0.2)
                assert call("select", id=rows[1]["id"], live=True)["live"]
                assert sp.check_output(request) == b"18082"
                pending = pathlib.Path("run/routing.pending")
                token = pending.read_text()
                assert call("guard-result",token=token,ok=False)["ok"]
                assert call("metrics")["reverted"]
                assert sp.check_output(request) == b"18081"
                assert call("select", id=rows[1]["id"], live=True)["live"]
                assert pending.read_text() != token
                assert call("guard-result",token=pending.read_text(),ok=True)["ok"]
                assert not pending.exists()
                assert call("select", id="auto", live=True)["live"]
                assert sp.check_output(request) == b"18081"
                assert call("routes", routes=dict(direct=["*.first.example"]), live=True)["live"]
                assert sp.check_output(request) == b"18080"
                sock.sendall(b"\r\n")
                assert sock.makefile("rb").read().endswith(b"18080")
                print("live pin, auto, routes and direct stream OK")
            assert not call("routes", routes=dict(lists=[dict(name="vpn", proxy=["first.example"], networks=[], interface="wg0")]), live=True)["live"]
            assert sp.check_output(request) == b"18080"

            # Fixture tools and hostname exist only in the isolated lab.
            pathlib.Path("nsswitch").write_text("hosts: files\n")
            sp.run(["mount", "--bind", "nsswitch", "/etc/nsswitch.conf"], check=True)
            pathlib.Path("hosts").write_text("1.1.1.1 lists.example\n")
            sp.run(["mount", "--bind", "hosts", "/etc/hosts"], check=True)
            pathlib.Path("curl").write_text("#!/bin/sh\ncat >/dev/null\nprintf '%s\\n200:\\n' \"$BODY\"\n")
            pathlib.Path("nft").write_text("#!/bin/sh\nif [ \"$1\" = list ]; then echo expires; else exec "+sp.check_output(["which","nft"],text=True).strip()+" \"$@\"; fi\n")
            for tool in ["curl", "nft"]:
                pathlib.Path(tool).chmod(0o700)
            pathlib.Path("run/health").write_text("active")
            os.environ.update(PATH=d+":"+os.environ["PATH"], BODY="old.example", VEYRA_AUTO_LISTS="1")
            call("routes",routes={})
            call("fetch-list",name="demo",url="https://lists.example/feed",hours=1)
            assert call("routes",routes=call("list")["routes"],live=True)["live"]
            call("guard-result",token=pending.read_text(),ok=True)
            db=pathlib.Path("db/catalog.json")
            for body, failures in [("<html>",1),("new.example",0)]:
                state=json.loads(db.read_text())
                state["remote_lists"]["demo"]["updated"]=1
                db.write_text(json.dumps(state))
                os.environ["BODY"]=body
                assert call("due")["failed"]==failures
                domain="old.example" if failures else "new.example"
                result=call("inspect",target=domain)
                assert result["active"]["tag"]==result["saved"]["tag"]=="auto"
            print("scheduled list validation and live update OK")
