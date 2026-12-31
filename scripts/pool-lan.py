"""Run via pool-lan.sh only. Two VLESS endpoints per subscription generation."""
import fcntl
import json
import os
import select
import shutil
import socket
import socketserver
import ssl
import subprocess
import sys
import threading
import time
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

if os.environ.get("VEYRA_TEST_NS") != os.readlink("/proc/self/ns/net"):
    raise SystemExit("Use bash scripts/pool-lan.sh")
failure = os.environ.get("POOL_FAILURE", "https")
assert failure in ("https", "disabled", "interrupted", "direct", "probe", "opt-out",
                   "busy", "respawn", "interrupted-respawn")
run = Path(os.environ["VEYRA_RUN"])
pending = run / "routing.pending"
catalog = Path(os.environ["VEYRA_DIR"]) / "catalog.json"
uuid = "00000000-0000-4000-8000-000000000001"
target = ("192.0.2.1", 9090)
generation = 1
checked = set()
failing = set()


def call(action, *, error=None, **kwargs):
    result = subprocess.run(["veyra", action], input=json.dumps(kwargs), text=True,
                            capture_output=True, timeout=20)
    if error:
        assert result.returncode and json.loads(result.stdout)["error"] == error, result
    else:
        assert not result.returncode, (action, result.stdout, result.stderr)
    return json.loads(result.stdout)


class HTTPS(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        body = b""
        if self.path == "/feed":
            body = "".join(f"vless://{uuid}@127.0.0.1:{10000+n}?security=tls&sni=feed.test#Node{n}\n"
                           for n in endpoints(generation)).encode()
            self.send_response(200)
        elif self.path == "/generate_204":
            checked.add(self.client_address[0])
            if failure == "opt-out" and self.client_address[0] in addresses(2):
                Path("/run/disabled").touch()
            self.send_response(503 if self.client_address[0] in failing else 204)
        else:
            self.send_response(404)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


# Include the egress IP and port in every response to detect silent UDP reconnects.
def echo(address, data):
    return f"{address[0]}:{address[1]} ".encode() + data


class TCP(socketserver.StreamRequestHandler):
    def handle(self):
        for data in self.rfile:
            self.wfile.write(echo(self.client_address, data))


class UDP(socketserver.DatagramRequestHandler):
    def handle(self):
        self.wfile.write(echo(self.client_address, self.rfile.read()))


def endpoints(group):
    return (group * 10 + 1, group * 10 + 2)


def addresses(group):
    return {f"127.0.0.{n}" for n in endpoints(group)}


def serve(server):
    stack.callback(server.server_close)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    stack.callback(server.shutdown)


def launch(*args, port):
    child = stack.enter_context(subprocess.Popen(args, stdout=subprocess.DEVNULL))
    stack.callback(child.terminate)
    for _ in range(80):
        assert child.poll() is None, args
        try:
            with socket.create_connection(("127.0.0.1", port), .1):
                return child
        except OSError:
            time.sleep(.05)
    raise AssertionError(f"port {port} did not open")


def peers():
    server = dict(inbounds=[], outbounds=[], routing=dict(rules=[]))
    for group in (1, 2, 3):
        for n in endpoints(group):
            tag = str(n)
            server["inbounds"].append(dict(
                tag=tag, listen="127.0.0.1", port=10000+n, protocol="vless",
                settings=dict(clients=[dict(id=uuid)], decryption="none"),
                streamSettings=dict(security="tls", tlsSettings=dict(certificates=[dict(
                    certificateFile="/run/cert.pem", keyFile="/run/key.pem")]))))
            for port in (9090, 443):
                name = f"{tag}-{port}"
                server["outbounds"].append(dict(
                    tag=name, protocol="freedom", sendThrough=f"127.0.0.{n}",
                    settings=dict(redirect=f"1.1.1.1:{port}")))
                server["routing"]["rules"].append(dict(
                    type="field", inboundTag=[tag], port=str(port), outboundTag=name))
    Path("/run/peers.json").write_text(json.dumps(server))
    launch("xray", "run", "-config", "/run/peers.json", port=10011)


def connect(group):
    # Only sockets created while inside the LAN peer belong to that namespace.
    with open("/proc/self/ns/net", "rb") as here, open(f"/proc/{sys.argv[1]}/ns/net", "rb") as lan:
        os.setns(lan.fileno())
        try:
            tcp = stack.enter_context(socket.create_connection(target, timeout=4))
            udp = stack.enter_context(socket.socket(socket.AF_INET, socket.SOCK_DGRAM))
            udp.settimeout(4)
            udp.connect(target)
        finally:
            os.setns(here.fileno())
    stream = stack.enter_context(tcp.makefile("rb"))
    identities = {}

    def exchange():
        for sock in (tcp, udp):
            msg = f"{time.monotonic_ns()}\n".encode()
            sock.sendall(msg)
            answer = stream.readline() if sock is tcp else sock.recv(128)
            identity, _, data = answer.partition(b" ")
            assert data == msg, answer
            assert identity.decode().split(":")[0] in addresses(group), (group, identity)
            assert identities.setdefault(sock, identity) == identity, "connection replaced"

    exchange()
    return exchange


def cycle(*, first=False):
    if not first:
        guard.stdin.write("next\n")
        guard.stdin.flush()
    assert select.select([guard.stdout], [], [], 12)[0], "guard stalled"
    assert guard.stdout.readline() == "ready\n", "guard stopped"


def pin():
    # Reproduce a saved stable decision which the next feed will retire.
    tag = json.loads((run / "active.json").read_text())["routing"]["balancers"][0]["selector"][-1]
    key = tag.removeprefix("node-")
    (run / "choice").write_text(f"{key} 123\n")
    (run / "selection.json").write_text(json.dumps(dict(id=key, pid=str(core.pid))))
    subprocess.run(["packages/restore-choice"], check=True, timeout=6)
    assert tag in override()
    return tag


def override():
    result = subprocess.check_output(
        ["xray", "api", "bi", "-s", "127.0.0.1:10990", "auto"], timeout=5, text=True)
    return result.split("- Selects:")[0]


def interrupt_update():
    # Pause only the scheduler's adrules call after the live change. Kill the
    # scheduler before it learns the result or updates its on-disk snapshot.
    hook = Path("/run/hook")
    hook.mkdir()
    shim = hook / "xray"
    shim.write_text("""#!/bin/sh
set -e
if [ "$1 $2" != "api adrules" ]; then exec "$REAL_XRAY" "$@"; fi
"$REAL_XRAY" "$@"
touch /run/hook/applied
for n in $(seq 1 100); do
    [ -f /run/hook/done ] && exit 0
    sleep .05
done
""")
    shim.chmod(0o700)
    env = dict(os.environ, REAL_XRAY=shutil.which("xray"), PATH=str(hook) + ":" + os.environ["PATH"])
    with subprocess.Popen(["veyra", "due"], env=env) as writer:
        try:
            deadline = time.monotonic() + 20
            while not (hook / "applied").exists():
                assert writer.poll() is None and time.monotonic() < deadline, "adrules not reached"
                time.sleep(.02)
        finally:
            writer.kill()
            writer.wait()
            (hook / "done").touch()
    assert pending.read_text().startswith("preparing-")


def stage(group):
    global generation
    generation = group
    saved = json.loads(catalog.read_text())
    saved["sources"]["Primary"].update(hours=1, updated=0)
    catalog.write_text(json.dumps(saved))
    checked.clear()
    if group == 3 and failure in ("interrupted", "interrupted-respawn"):
        interrupt_update()
    else:
        result = call("due")
        assert result["poolStaged"] and result["failed"] == 0, (result, checked, call("metrics"))
    assert addresses(group) <= checked, checked
    assert (run / "routing.previous").is_file()
    return pending.read_text()


with ExitStack() as stack:
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain("/run/cert.pem", "/run/key.pem")
    http = ThreadingHTTPServer(("1.1.1.1", 443), HTTPS)
    http.socket = tls.wrap_socket(http.socket, server_side=True)
    serve(http)
    serve(socketserver.ThreadingTCPServer(("1.1.1.1", 9090), TCP))
    serve(socketserver.UDPServer(("1.1.1.1", 9090), UDP))
    peers()
    assert call("subscribe", name="Primary", url="https://feed.test/feed")["outbounds"] == 2
    direct = ["gstatic.com"] if failure == "direct" else []
    call("routes", routes=dict(networks=["192.0.2.1/32"], direct=direct))
    core = launch("veyra", "run", port=10990)
    guard = stack.enter_context(subprocess.Popen(
        ["packages/guard"], env=dict(os.environ, PATH="/run/clock:" + os.environ["PATH"]),
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True))
    stack.callback(guard.stdin.close)
    cycle(first=True)
    assert call("metrics")["mode"] == "active"
    pin()
    original = connect(1)
    if failure in ("direct", "probe", "opt-out"):
        before = (run / "active.json").read_bytes()
        if failure == "probe":
            failing.update(addresses(2))
        generation = 2
        saved = json.loads(catalog.read_text())
        saved["sources"]["Primary"].update(hours=1, updated=0)
        catalog.write_text(json.dumps(saved))
        result = call("due")
        assert not result["poolStaged"] and result["failed"] == 0, result
        assert (run / "active.json").read_bytes() == before
        assert not pending.exists() and call("list")["poolDelta"]
        if failure == "direct":
            assert "1.1.1.1" in checked and not checked & addresses(2), checked
        else:
            assert checked & addresses(2), checked
        connect(1)
        original()
        print(f"Blocked unsafe pool change ({failure}), catalog saved and LAN unaffected")
        raise SystemExit(0)
    token = stage(2)
    original()
    second = connect(2)
    call("guard-result", token="stale", ok=True, error="stale check")
    assert pending.read_text() == token
    checked.clear()
    # A short catalog read racing guard-result must not discard confirmation.
    fd = os.open(catalog.parent, os.O_RDONLY)
    fcntl.flock(fd, fcntl.LOCK_EX)
    release = threading.Timer(.5, os.close, (fd,))
    release.start()
    cycle()
    release.join()
    assert addresses(2) & checked, checked
    assert not pending.exists()
    assert not call("list").get("poolDelta")
    assert not (run / "choice").exists() and not (run / "selection.json").exists()
    original()
    second()
    previous = pin()
    confirmed = connect(2)
    prior = json.loads((run / "active.json").read_text())
    preferred = (run / "preferred.json").read_bytes()
    print("Scheduled replacement kept LAN TCP and UDP, new flows use the verified pool")
    token = stage(3)
    candidate = connect(3)
    if failure in ("respawn", "interrupted-respawn"):
        saved = catalog.read_bytes()
        # procd reuses the same environment for every automatic respawn.
        # A second exit must not turn the rejected catalog into a live pool.
        for _ in range(2):
            core.kill()
            core.wait(timeout=5)
            core = launch("veyra", "run", port=10990)
            cycle()
            assert not pending.exists() and call("metrics")["reverted"]
            assert json.loads((run / "active.json").read_text()) == prior
            assert (run / "preferred.json").read_bytes() == preferred
            assert catalog.read_bytes() == saved and call("list")["poolDelta"]
            connect(2)
        # A deliberate service start still loads the user's saved catalog.
        core.terminate()
        core.wait(timeout=5)
        os.environ["VEYRA_POOL_SESSION"] = "second"
        core = launch("veyra", "run", port=10990)
        cycle()
        assert not call("metrics")["reverted"] and not call("list").get("poolDelta")
        connect(3)
        print(f"Rollback ({failure}) survived two core exits, explicit start loaded saved pool")
        raise SystemExit(0)
    if failure in ("https", "busy"):
        failing.update(addresses(3))
        cycle()
        assert pending.read_text() == token and call("metrics")["mode"] == "checking"
        if failure == "busy":
            # Hold the actual catalog lock through guard-result's three-second
            # retry window. A healthy candidate afterwards is still rejected.
            fd = os.open(catalog.parent, os.O_RDONLY)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX)
                cycle()
                assert pending.read_text() == token and call("metrics")["mode"] == "bypass"
            finally:
                os.close(fd)
            failing.clear()
    elif failure == "disabled":
        Path("/run/disabled").touch()
    cycle()
    assert not pending.exists() and call("metrics")["reverted"]
    assert call("list")["poolDelta"]
    assert previous in override()
    connect(2)
    for exchange in (original, second, confirmed, candidate):
        exchange()
    assert core.poll() is None
    assert call("metrics")["packets"] > 0
    print(f"Rollback ({failure}) restored new LAN flows, TCP and UDP from all three pools survived")
