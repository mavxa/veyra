"""Run only from netns.sh. Exercise a proxy with the same remote IP as direct WAN."""
from contextlib import ExitStack
import json
import os
from pathlib import Path
import subprocess as sp
import tempfile
import time

cli = Path(__file__).resolve().parents[1] / "backend/target/debug/veyra"
assert os.readlink("/proc/self/ns/net") == os.environ["VEYRA_TEST_NS"]
peer = ["nsenter", "-t", os.environ["VEYRA_TEST_CLIENT"], "-n", "--"]
wan = ["nsenter", "-t", os.environ["VEYRA_TEST_WAN"], "-n", "--"]


def call(action, **params):
    return json.loads(sp.check_output([cli, action], input=json.dumps(params), text=True, timeout=5))


with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
    os.chdir(tmp)
    sp.run(wan + ["ip", "link", "set", "lo", "up"], check=True)
    sp.run(wan + ["ip", "addr", "add", "1.1.1.1/32", "dev", "lo"], check=True)
    os.environ.update(VEYRA_RUN=tmp+"/run", VEYRA_DIR=tmp+"/db", VEYRA_TRACE="1")
    server = {
        "inbounds": [
            dict(listen="198.51.100.2", port=19666, protocol="shadowsocks",
                 settings=dict(network="tcp,udp", method="aes-256-gcm", password="synthetic"))
        ],
        "outbounds": [
            dict(tag="deny", protocol="blackhole", settings=dict(response=dict(type="http"))),
            dict(tag="loop", protocol="freedom", settings=dict(redirect="1.1.1.1:19999")),
        ],
        "routing": dict(rules=[dict(network="udp", outboundTag="loop")]),
    }
    Path("server.json").write_text(json.dumps(server))
    node = call("add", links="ss://aes-256-gcm:synthetic@198.51.100.2:19666#Tunnel")["nodes"][0]
    call("routes", routes=dict(networks=["192.0.2.1/32"]))
    processes = []
    for cmd in [
        wan + ["python3", "-c", """
import socket
with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
    sock.bind(('1.1.1.1',19999))
    data, remote = sock.recvfrom(32)
    sock.sendto(data,remote)
"""],
        wan + ["xray", "run", "-config", "server.json"],
        [cli, "run"],
    ]:
        proc = stack.enter_context(sp.Popen(cmd, stdout=sp.DEVNULL))
        stack.callback(proc.terminate)
        processes.append(proc)
    for _ in range(40):
        assert all(p.poll() is None for p in processes)
        if Path("run/trace.sock").exists() and call("metrics")["running"]:
            time.sleep(.1)
            break
        time.sleep(.05)
    else:
        raise TimeoutError("observer not ready")
    # Log and packet readers run independently. A SYN processed before
    # its dispatcher line must stay unconfirmed. Require two different
    # proven requests and reject even a single incorrect interface.
    for _ in range(6):
        code = sp.check_output(peer + [
            "curl", "-qsS", "--noproxy", "*", "--max-time", "4", "-o", "/dev/null",
            "-w", "%{http_code}", "--resolve", "tunnel.example:80:192.0.2.1", "http://tunnel.example/"
        ])
        assert code == b"403", code
        rows = call("inspect", target="tunnel.example", device="10.77.0.2")["observed"]
        assert all(e["egress"] in (None, "uplink") and e["resetToken"] is None
                   and e["tag"] == "node-" + node["id"] for e in rows), rows
        if len({e["id"] for e in rows if e["egress"] == "uplink"}) >= 2:
            break
    else:
        raise AssertionError(rows)
    # The optional dialer also sees UDP but must neither break it nor claim a TCP observation.
    sp.run(peer + ["python3", "-c", """
import socket
with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
    s.settimeout(3)
    s.sendto(b'probe', ('192.0.2.1',9999))
    assert s.recv(32) == b'probe'
"""], check=True)
    rows = call("inspect", target="192.0.2.1", device="10.77.0.2")["observed"]
    assert any(e["network"] == "UDP" and e["egress"] is None for e in rows), rows
    print("Proxy TCP tunnel SYN on uplink, UDP unchanged, no tunnel reset OK")
