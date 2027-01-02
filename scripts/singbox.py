"""Synthetic smoke test with xray and sing-box in PATH, after cargo build."""
import base64, http.server, json, os, pathlib, select, shutil, socket, subprocess, sys, tempfile, threading, time

cli = pathlib.Path(__file__).resolve().parents[1] / "backend/target/debug/veyra"


def request(action, success=True, **data):
    result = subprocess.run([cli, action], input=json.dumps(data), text=True,
                            capture_output=True, timeout=10)
    assert (result.returncode == 0) == success, (action, result.stdout)
    assert "test-password" not in result.stdout + result.stderr
    return json.loads(result.stdout)


with tempfile.TemporaryDirectory() as tmp, socket.socket() as upstream:
    os.environ.update(VEYRA_DIR=tmp, VEYRA_RUN=tmp + "/run")
    upstream.bind(("127.0.0.1", 0))
    upstream.listen()
    upstream.settimeout(4)
    url = f"http://user:test-password@127.0.0.1:{upstream.getsockname()[1]}"
    sb = shutil.which("sing-box")
    assert sb
    pathlib.Path(tmp, "sing-box").symlink_to(sb)
    old_path = os.environ["PATH"]
    os.environ["PATH"] = tmp
    first = request("sing-box-add", links=url)["nodes"][0]["id"]
    catalog = pathlib.Path(tmp) / "catalog.json"
    request("sing-box-routes", routes={"block": ["blocked.localhost"], "direct": ["localhost"]})
    before = catalog.read_bytes()
    assert request("sing-box-check")["ok"]
    with socket.socket() as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind(("127.0.0.1", 11808))
    core = subprocess.Popen([cli, "sing-box-run"])
    try:
        for _ in range(100):
            assert core.poll() is None
            try:
                client = socket.create_connection(("127.0.0.1", 11808), timeout=4)
                break
            except ConnectionRefusedError:
                time.sleep(0.03)
        else:
            raise AssertionError("SOCKS listener unavailable")
        # A local HTTP server is reachable directly, while a more specific block wins.
        with socket.socket() as direct:
            direct.bind(("127.0.0.1", 0))
            direct.listen()
            direct.settimeout(3)
            for host, blocked in [(b"localhost", False), (b"blocked.localhost", True),
                                  (b"sub.blocked.localhost", True)]:
                with socket.create_connection(("127.0.0.1", 11808), timeout=3) as sock:
                    sock.sendall(b"CONNECT " + host + b":" + str(direct.getsockname()[1]).encode()
                                 + b" HTTP/1.1\r\nHost: " + host + b"\r\n\r\n")
                    if blocked:
                        try:
                            # CONNECT can return 200 before the route rejects the stream.
                            while sock.recv(256):
                                pass
                        except ConnectionResetError:
                            pass
                        assert not select.select([direct, upstream], [], [], 0.1)[0]
                    else:
                        with direct.accept()[0] as peer:
                            assert b" 200 " in sock.recv(256)
                            sock.sendall(b"ping")
                            assert peer.recv(4) == b"ping"
        with client, client.makefile("rb") as stream:
            client.sendall(b"\x05\x01\x00")
            assert stream.read(2) == b"\x05\x00"
            client.sendall(b"\x05\x01\x00\x01\xc0\x00\x02\x01\x01\xbb")
            with upstream.accept()[0] as proxy, proxy.makefile("rb") as request_stream:
                proxy.settimeout(4)
                assert request_stream.readline().startswith(b"CONNECT 192.0.2.1:443 ")
                headers = []
                while line := request_stream.readline():
                    if line == b"\r\n":
                        break
                    headers.append(line)
                assert any(h.lower().startswith(b"proxy-authorization: basic ") for h in headers)
                proxy.sendall(b"HTTP/1.1 200 OK\r\n\r\npong")
                assert stream.read(2) == b"\x05\x00"
                client.sendall(b"ping")
                assert request_stream.read(4) == b"ping"
    finally:
        core.terminate()
        core.wait(timeout=5)
    assert before == catalog.read_bytes()
    assert "transport" in request("sing-box-add", False, links="trojan://test-password@localhost:443?type=xhttp")["error"]
    assert before == catalog.read_bytes()
    body = "\n".join(f"trojan://test-password@localhost:{port}?type=ws" for port in range(4000, 4050))
    report = request("sing-box-import", name="test", body=body)
    assert report["outbounds"] == 51
    assert request("sing-box-check")["ok"]
    assert "favorite mode" in request("sing-box-favorites", False, ids=[first], mode="prefer")["error"]
    node = next(n for n in report["nodes"] if n["transport"] == "ws")
    request("sing-box-toggle", id=node["id"], enabled=False)
    assert request("sing-box-select", id=first)["selected"] == first
    assert request("sing-box-rollback")["outbounds"] == 50
    assert "geosite" in request("sing-box-routes", False, routes={"proxy": ["geosite:test"]})["error"]
    stub = pathlib.Path(tmp, "curl")
    stub.write_text("#!/bin/sh\n/bin/cat >/dev/null\nprintf 'trojan://test-password@example.org:443#First\\n200:\\n'\n")
    stub.chmod(0o700)
    request("sing-box-subscribe", name="demo", url="https://example.org/demo")
    assert request("sing-box-refresh", name="demo")["outbounds"] == 51
    good = catalog.read_bytes()
    stub.write_text("#!/bin/sh\nexit 28\n")
    assert request("sing-box-refresh", False, name="demo")["error"] == "fetch"
    assert catalog.read_bytes() == good
    os.environ["PATH"] = old_path
    assert request("check")["outbounds"] == 51

with tempfile.TemporaryDirectory() as tmp:
    os.environ.update(VEYRA_DIR=tmp, VEYRA_RUN=tmp + "/run")
    report = request("add", links="trojan://test-password@localhost:443\n"
                     "trojan://test-password@localhost:444?type=xhttp\n"
                     "trojan://test-password@localhost:445")
    pinned, xhttp, mux = [row["id"] for row in report["nodes"]]
    request("select", id=pinned)
    request("transport", id=mux, options={"mux": 2})
    request("toggle", id=xhttp, enabled=False)
    catalog = pathlib.Path(tmp) / "catalog.json"
    before = catalog.read_bytes()
    rows = request("sing-box-list")["nodes"]
    errors = {row["id"]: row["singBoxError"] for row in rows}
    assert errors[pinned] is None
    assert "XHTTP" in errors[xhttp] and "mux" in errors[mux]
    assert request("sing-box-check")["ok"]
    assert request("sing-box-select", False, id=mux)["error"] == errors[mux]
    assert catalog.read_bytes() == before
    assert "singBoxError" not in request("list")["nodes"][0]

uid = "00000000-0000-4000-8000-000000000001"
vmess = {"v": "2", "add": "example.org", "port": "443", "id": uid, "net": "tcp", "tls": "tls"}
for link in [
    "hy2://test-password@example.org:443",
    "trojan://test-password@example.org:443?type=grpc&serviceName=test",
    "trojan://test-password@example.org:443?type=httpupgrade&host=example.org&path=/test",
    "socks5://127.0.0.1:23456",
    "ss://aes-128-gcm:test-password@example.org:443",
    "trojan://test-password@example.org:443",
    "vmess://" + base64.b64encode(json.dumps(vmess).encode()).decode(),
    f"vless://{uid}@example.org:443?security=tls&alpn=h2&fp=chrome",
    f"vless://{uid}@example.org:443?security=reality&sni=example.org&pbk=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAE&sid=1234",
]:
    with tempfile.TemporaryDirectory() as tmp:
        os.environ.update(VEYRA_DIR=tmp, VEYRA_RUN=tmp + "/run")
        request("sing-box-add", links=link)
        assert request("sing-box-check")["ok"]

# Exercise URLTest against two local HTTP CONNECT proxies. Only the test process
# substitutes an HTTP probe and a short interval, keeping production defaults intact.
class Proxy(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response_only(200)
        self.end_headers()
        self.wfile.write(self.server.label)

    def do_CONNECT(self):
        if not self.server.online:
            self.send_error(503)
            return
        self.send_response_only(200)
        self.end_headers()
        self.connection.settimeout(3)
        if self.rfile.readline():
            self.wfile.write(b"HTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\n" + self.server.label)


def proxy(label):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Proxy)
    server.label = label
    server.online = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


with tempfile.TemporaryDirectory() as tmp, proxy(b"A") as a, proxy(b"B") as b, proxy(b"D") as direct:
    os.environ.update(VEYRA_DIR=tmp, VEYRA_RUN=tmp + "/run", VEYRA_HEALTH_MINUTES="5")
    links = "\n".join(f"http://127.0.0.1:{p.server_port}" for p in (a, b))
    request("sing-box-add", links=links)
    request("sing-box-routes", routes={"direct": ["localhost"]})
    wrapper = pathlib.Path(tmp, "sing-box")
    wrapper.write_text(f"#!{sys.executable}\n" + """
import json, os, sys
config = json.load(sys.stdin)
pool, = [o for o in config["outbounds"] if o["type"] == "urltest"]
assert pool["interval"] == "5m" and pool["url"] == "https://www.gstatic.com/generate_204"
assert set(pool["outbounds"]) == {o["tag"] for o in config["outbounds"] if o["type"] == "http"}
assert config["route"]["final"] == "direct"
assert any(r.get("inbound") == ["local"] and r["outbound"] == pool["tag"] for r in config["route"]["rules"])
pool.update(url="http://probe.invalid/", interval="1s")
fd = os.memfd_create("test")
os.write(fd, json.dumps(config).encode())
os.lseek(fd, 0, 0)
os.dup2(fd, 0)
""" + f"os.execv({sb!r}, sys.argv)\n")
    wrapper.chmod(0o700)
    b.online = False
    core = subprocess.Popen([cli, "sing-box-run"], env={**os.environ, "PATH": tmp})

    def fetch(host="127.0.0.1"):
        assert core.poll() is None
        return subprocess.run(["curl", "-q", "--noproxy", "", "-s", "-m", "2",
                               "-x", "socks5h://127.0.0.1:11808",
                               f"http://{host}:{direct.server_port}/"], capture_output=True).stdout

    def expect(label):
        for _ in range(60):
            if fetch() == label:
                return
            time.sleep(0.1)
        raise AssertionError(f"URLTest did not select {label}")

    try:
        expect(b"A")
        a.online, b.online = False, True
        expect(b"B")
        b.online = False
        assert fetch() == b""
        assert fetch("localhost") == b"D"
        a.online = True
        expect(b"A")
    finally:
        core.terminate()
        core.wait(timeout=5)
