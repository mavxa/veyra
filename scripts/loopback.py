"""Offline smoke test: curl -> Veyra SOCKS -> Xray XHTTP/TLS -> synthetic HTTP rejection."""

import json, os, pathlib, socket, subprocess, tempfile, time

root = pathlib.Path(__file__).resolve().parents[1]
cli = root / "backend/target/debug/veyra"
uuid = "00000000-0000-4000-8000-000000000001"


def request(action, success=True, **args):
    p = subprocess.run(
        [cli, action],
        input=json.dumps(args),
        text=True,
        capture_output=True,
        timeout=10,
    )
    assert (p.returncode == 0) == success, (action, p.stdout)
    assert uuid not in p.stdout
    return json.loads(p.stdout)


with tempfile.TemporaryDirectory() as tmp:
    os.chdir(tmp)
    os.environ.update(
        VEYRA_DIR=tmp + "/state",
        VEYRA_RUN=tmp + "/runtime",
        SSL_CERT_FILE=tmp + "/ca.pem",
    )
    subprocess.run(
        [
            "openssl",
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-days",
            "1",
            "-subj",
            "/CN=Veyra Test CA",
            "-addext",
            "subjectAltName=DNS:localhost,IP:127.0.0.1",
            "-keyout",
            "ca.key",
            "-out",
            "ca.pem",
        ],
        check=True,
        stderr=subprocess.DEVNULL,
    )
    subprocess.run(
        [
            "openssl",
            "req",
            "-new",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-subj",
            "/CN=localhost",
            "-addext",
            "subjectAltName=DNS:localhost,IP:127.0.0.1",
            "-keyout",
            "key.pem",
            "-out",
            "req",
        ],
        check=True,
        stderr=subprocess.DEVNULL,
    )
    subprocess.run(
        [
            "openssl",
            "x509",
            "-req",
            "-in",
            "req",
            "-CA",
            "ca.pem",
            "-CAkey",
            "ca.key",
            "-copy_extensions",
            "copy",
            "-out",
            "cert.pem",
            "-days",
            "1",
        ],
        check=True,
        stderr=subprocess.DEVNULL,
    )
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    server = {
        "inbounds": [
            {
                "listen": "127.0.0.1",
                "port": port,
                "protocol": "vless",
                "settings": {"clients": [{"id": uuid}], "decryption": "none"},
                "streamSettings": {
                    "network": "xhttp",
                    "xhttpSettings": {"path": "/test"},
                    "security": "tls",
                    "tlsSettings": {
                        "certificates": [
                            {
                                "certificateFile": tmp + "/cert.pem",
                                "keyFile": tmp + "/key.pem",
                            }
                        ]
                    },
                },
            }
        ],
        "outbounds": [
            {"protocol": "blackhole", "settings": {"response": {"type": "http"}}}
        ],
    }
    pathlib.Path("server.json").write_text(json.dumps(server))
    link = f"vless://{uuid}@127.0.0.1:{port}?type=xhttp&mode=stream-one&security=tls&sni=localhost&path=%2Ftest#DE"
    one = request("add", links=link)
    snapshot = pathlib.Path("state/catalog.json")
    assert snapshot.stat().st_mode & 0o777 == 0o600
    request("import", name="Primary", body="invalid", success=False)
    request("toggle", id=one["nodes"][0]["id"], enabled=False, success=False)
    request("import", name="Primary", body=link, preview=True)
    assert request("list") == one
    request("import", name="Primary", body=link)
    assert request("rollback") == one
    children = []
    try:
        children.append(subprocess.Popen(["xray", "run", "-config", "server.json"]))
        children.append(subprocess.Popen([cli, "run"]))
        time.sleep(0.6)
        assert all(p.poll() is None for p in children)
        result = subprocess.check_output(
            [
                "curl",
                "-q",
                "--max-time",
                "4",
                "-sS",
                "-o",
                "/dev/null",
                "-w",
                "%{http_code}",
                "--noproxy",
                "",
                "--proxy",
                "socks5h://127.0.0.1:10808",
                "http://veyra.invalid/",
            ]
        )
        assert result == b"403", result
        print("XHTTP loopback OK")
        if client := os.getenv("VEYRA_TEST_CLIENT"):
            code = subprocess.check_output(
                [
                    "nsenter",
                    "-t",
                    client,
                    "-n",
                    "--",
                    "curl",
                    "-q",
                    "--noproxy",
                    "*",
                    "-sS",
                    "--max-time",
                    "5",
                    "-o",
                    "/dev/null",
                    "-w",
                    "%{http_code}",
                    "http://192.0.2.1/",
                ]
            )
            assert code == b"403", code
            print("LAN TProxy over XHTTP OK")
    finally:
        for p in children:
            p.terminate()
            p.wait(timeout=3)
