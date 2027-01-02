"""Synthetic smoke test with xray and sing-box in PATH, after cargo build."""
import base64, json, os, pathlib, select, shutil, socket, subprocess, tempfile, time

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
    assert "one server" in request("sing-box-run", False)["error"]
    node = next(n for n in report["nodes"] if n["transport"] == "ws")
    request("sing-box-toggle", id=node["id"], enabled=False)
    assert request("sing-box-select", id=first)["selected"] == first
    assert request("sing-box-rollback")["outbounds"] == 50
    assert "routing" in request("sing-box-routes", False, routes={"proxy": ["example.org"]})["error"]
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
