"""Run only from netns.sh. Exercise a proxy with the same remote IP as direct WAN."""
from contextlib import ExitStack
import json
import os
from pathlib import Path
import shutil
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
    lab = os.environ.copy()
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
    for _ in range(3):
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
    udp_probe = peer + ["python3", "-c", """
import socket
import sys
v6 = len(sys.argv) > 1
with socket.socket(socket.AF_INET6 if v6 else socket.AF_INET, socket.SOCK_DGRAM) as s:
    s.settimeout(3)
    s.sendto(b'probe', ('2001:db8::1' if v6 else '192.0.2.1',9999))
    assert s.recv(32) == b'probe'
"""]
    sp.run(udp_probe, check=True)
    rows = call("inspect", target="192.0.2.1", device="10.77.0.2")["observed"]
    assert any(e["network"] == "UDP" and e["egress"] is None for e in rows), rows
    print("Proxy TCP tunnel SYN on uplink, UDP unchanged, no tunnel reset OK")

    # Reuse the isolated client and SS server after releasing both TProxy ports.
    if shutil.which("sing-box"):
        proc.terminate()
        proc.wait(timeout=4)
        os.environ.pop("VEYRA_TRACE")
        os.environ["VEYRA_DIR"] = tmp+"/singbox"
        node = call("sing-box-add", links="ss://aes-256-gcm:synthetic@proxy.test:19666")["nodes"][0]
        routes = dict(
            networks=["192.0.2.1/32", "2001:db8::1/128"],
            block=["blocked.example"], direct=["direct.example"],
            bypass_devices=["10.77.0.3"], proxy_devices=["10.77.0.4"],
            lists=[dict(name=name, proxy=[name+".example"], networks=[]) for name in ("video", "empty")],
            groups=[dict(name=name, members=[member], lists=[name], strategy="leastPing")
                    for name, member in [("video", node["id"]), ("empty", "0"*24)]],
        )
        routes["lists"].append(dict(name="work", proxy=["work.example"], networks=[], interface="alternate"))
        call("sing-box-routes", routes=routes)
        for ip in ("10.77.0.3", "10.77.0.4"):
            sp.check_call(peer + ["ip", "addr", "add", ip+"/24", "dev", "client0"])
        core = stack.enter_context(sp.Popen([cli, "sing-box-run"]))
        stack.callback(core.terminate)
        time.sleep(.5)
        sp.check_call(["nft", "delete", "table", "inet", "fw4"])
        sp.check_call(["nft", "add", "table", "inet", "fw4"])
        network = cli.parents[3] / "packages/network"
        sp.check_call([network, "block"], env=lab)
        assert core.poll() is None
        blocked = peer + ["curl", "-qs", "--noproxy", "*", "--max-time", "1", "http://198.51.100.2:8081/"]
        assert sp.run(blocked, capture_output=True).returncode != 0
        sp.check_call([network, "renew"], env=lab)
        for resolver in ("192.0.2.1", "2001:db8::1"):
            for mode in ("+tcp", "+notcp"):
                answer = sp.check_output(peer + ["dig", "@"+resolver, "veyra.test", "A",
                    mode, "+time=2", "+tries=1", "+short"])
                assert answer.strip() == b"192.0.2.77", answer
        for target, source, tag, status in [
            ("other.example", 2, "direct", "200"),
            ("video.example", 2, "node-"+node["id"], "403"),
            ("empty.example", 2, "block", "000"),
            ("video.example", 3, "direct", "200"),
            ("other.example", 4, "node-"+node["id"], "403"),
            ("blocked.example", 3, "block", "000"),
            ("direct.example", 4, "direct", "200"),
            ("192.0.2.1", 2, "node-"+node["id"], "403"),
            ("2001:db8::1", 2, "node-"+node["id"], "403"),
        ]:
            device = f"10.77.0.{source}" if ":" not in target else "fd77::2"
            decision = call("inspect", target=target, device=device)["saved"]
            assert decision["tag"] == tag, decision
            resolve = ["--resolve", f"{target}:8081:198.51.100.2"] if target.endswith(".example") else []
            host = f"[{target}]" if ":" in target else target
            result = sp.run(peer + ["curl", "-qs", "--noproxy", "*", "--interface", device,
                "--max-time", "3", "-o", "/dev/null", "-w", "%{http_code}",
                *resolve,
                f"http://{host}:8081/"], capture_output=True, text=True)
            assert core.poll() is None and result.stdout == status, (target, device, result.stdout)
        assert call("inspect", target="work.example")["saved"]["tag"] == "iface-alternate"
        bound = peer + ["curl", "-qs", "--noproxy", "*", "--max-time", "2",
                        "--resolve", "work.example:8081:198.51.100.2", "http://work.example:8081/bound"]
        assert sp.check_output(bound).strip() == b"alternate"
        sp.check_call(["ip", "link", "set", "alternate", "down"])
        assert sp.run(bound, capture_output=True).returncode != 0
        sp.check_call(["ip", "link", "set", "alternate", "up"])
        assert sp.check_output(bound).strip() == b"alternate"
        sp.run(udp_probe, check=True)
        sp.run(udp_probe + ["v6"], check=True)
        sp.check_call([network, "down"], env=lab)
        assert not Path(lab["VEYRA_RUN"], "owned").exists()
        assert sp.run(["nft", "list", "table", "inet", "veyra"], capture_output=True).returncode != 0
        for family in ("-4", "-6"):
            assert b"22085" not in sp.check_output(["ip", family, "rule", "show"])
        sp.check_call([network, "up"], env=lab)
        assert core.poll() is None and sp.check_output(bound).strip() == b"alternate"
        print("sing-box dual-stack TProxy, DNS, interface recovery and network restart OK")
