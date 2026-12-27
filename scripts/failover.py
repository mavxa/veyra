"""Offline primary failure and recovery through three Shadowsocks endpoints."""

import socket, sys, os, json, threading, subprocess as sp, time, tempfile, pathlib, http.server
from contextlib import contextmanager

if len(sys.argv) == 1:
    os.execvp(
        "unshare",
        [
            "unshare",
            "-Urn",
            "--",
            sys.executable,
            __file__,
            os.readlink("/proc/self/ns/net"),
        ],
    )
if (
    sys.argv[1] == os.readlink("/proc/self/ns/net")
    or sp.check_output(["ip", "-o", "link"]).count(b"\n") != 1
):
    raise RuntimeError("expected isolated namespace")
sp.run(["ip", "link", "set", "lo", "up"], check=True)
sp.run(["ip", "addr", "add", "1.1.1.1/32", "dev", "lo"], check=True)
cli = pathlib.Path(__file__).resolve().parents[1] / "backend/target/debug/veyra"


def call(cmd, **args):
    return json.loads(sp.check_output([cli, cmd], input=json.dumps(args), text=True))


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

        pathlib.Path("test.json").write_text(json.dumps(c))
        with run("xray", "run", "-config", "test.json") as client:
            pathlib.Path("run/pid").write_text(str(client.pid))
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
                print("outage", outage, "via", r.stdout or "blocked")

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
                assert call("select", id="auto", live=True)["live"]
                assert sp.check_output(request) == b"18081"
                assert call("routes", routes=dict(direct=["*.first.example"]), live=True)["live"]
                assert sp.check_output(request) == b"18080"
                sock.sendall(b"\r\n")
                assert sock.makefile("rb").read().endswith(b"18080")
                print("live pin, auto, routes and direct stream OK")
            assert not call("routes", routes=dict(lists=[dict(name="vpn", proxy=["first.example"], networks=[], interface="wg0")]), live=True)["live"]
            assert sp.check_output(request) == b"18080"
