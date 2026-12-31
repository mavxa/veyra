"""Two local proxy hops. The final proxy is reachable only through the first."""
from contextlib import contextmanager, ExitStack
from pathlib import Path
import json
import os
import socket
import subprocess as sp
import tempfile
import time

root = Path(__file__).resolve().parents[1]
cli = root / "backend/target/debug/veyra"


def call(action, error=None, **args):
    payload = json.dumps({"action": action, **args})
    p = sp.run([cli, "rpc"], input=json.dumps({"payload": payload}), text=True,
               capture_output=True, timeout=8)
    result = json.loads(p.stdout)
    assert "synthetic" not in p.stdout
    assert result.get("error") == error, (action, result.get("error"))
    return result


@contextmanager
def run(args, port):
    p = sp.Popen(args, stdout=sp.DEVNULL, stderr=sp.DEVNULL)
    try:
        for _ in range(60):
            assert p.poll() is None
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=.2):
                    break
            except OSError:
                time.sleep(.05)
        else:
            raise TimeoutError("proxy did not start")
        yield
    finally:
        p.terminate()
        p.wait(timeout=5)


with tempfile.TemporaryDirectory() as tmp:
    os.chdir(tmp)
    os.environ.update(VEYRA_DIR=tmp+"/state", VEYRA_RUN=tmp+"/runtime")
    with ExitStack() as stack:
        entry, exit_port, dead = [
            stack.enter_context(socket.create_server(("127.0.0.1", 0))).getsockname()[1]
            for _ in range(3)
        ]
    fixture = {
        "inbounds": [
            dict(listen="127.0.0.1", port=entry, tag="entry", protocol="socks",
                 settings={"auth":"noauth"}),
            dict(listen="127.0.0.1", port=exit_port, tag="exit", protocol="shadowsocks",
                 settings={"method":"aes-256-gcm","password":"synthetic"}),
        ],
        "outbounds": [
            dict(tag="deny", protocol="blackhole", settings={"response":{"type":"http"}}),
            dict(tag="transit", protocol="freedom", settings={"redirect":f"127.0.0.1:{exit_port}"}),
        ],
        "routing":{"rules":[dict(type="field", inboundTag=["entry"], outboundTag="transit")]},
    }
    Path("fixture.json").write_text(json.dumps(fixture))
    rows = call("add", links=f"socks5://127.0.0.1:{entry}#Entry\nss://aes-256-gcm:synthetic@127.0.0.1:{dead}#Exit")["nodes"]
    first,last = [row["id"] for row in rows]
    call("transport", "invalid hop", id=last, options={"via":last})
    call("transport", "missing hop", id=last, options={"via":"0"*24})
    call("transport", "invalid mux", id=last, options={"mux":8})
    call("transport", "invalid fingerprint", id=last, options={"fingerprint":"chrome"})
    call("transport", id=last, options={"via":first}, expected=None)
    call("transport", "state changed", id=last, options={}, expected=None)
    call("transport", "invalid hop", id=first, options={"via":last})
    call("toggle", "missing hop", id=first, enabled=False)
    assert call("select", id=last)["outbounds"] == 1
    with run(["xray","run","-config","fixture.json"],entry), run([cli,"run"],10808):
        active=json.loads(Path("runtime/active.json").read_text())
        tags = [out["tag"] for out in active["outbounds"]]
        assert "hop-"+first in tags and "node-"+first not in tags
        assert active["outbounds"][0]["streamSettings"]["sockopt"]["dialerProxy"]=="hop-"+first
        code=sp.check_output(["curl","-qsS","--max-time","4","--noproxy","","--proxy",
                              "socks5h://127.0.0.1:10808","-o","/dev/null","-w","%{http_code}",
                              "http://veyra.invalid/"])
        assert code==b"403",code
    call("transport",id=last,options={})
    assert call("toggle",id=first,enabled=False)["outbounds"]==1
    n=call("add",links="trojan://synthetic@example.org:443#TLS")["nodes"][-1]
    call("select",id=n["id"])
    call("transport",id=n["id"],options={"fingerprint":"chrome","mux":4})
    call("transport","invalid noise",id=n["id"],options={"noise":True})
    call("transport","invalid fragment",id=n["id"],options={"fragment":True,"via":last})
    call("transport","invalid fragment",id=last,options={"fragment":True})
    call("transport","invalid mux",id=n["id"],options={"mux":255})
    call("transport","invalid fingerprint",id=n["id"],options={"fingerprint":"unknown"})
    print("Two-hop SOCKS5 + Shadowsocks, missing hop, cycles, pin, TLS and Mux OK")
