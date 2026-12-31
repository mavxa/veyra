"""Loopback only. Hold a TCP stream across an Xray outbound replacement."""
import json
import pathlib
import socket
import subprocess
import tempfile
import time
from contextlib import ExitStack


import os

with ExitStack() as stack:
    def listener():
        return stack.enter_context(socket.create_server(("127.0.0.1", 0)))

    def port(server):
        return server.getsockname()[1]

    def outbound(tag, target):
        return dict(tag=tag, protocol="freedom",
                    settings=dict(redirect=f"127.0.0.1:{port(target)}"))

    def api(command, *args):
        subprocess.run(["xray", "api", command, "-s", address, *args],
                       check=True, timeout=5, stdout=subprocess.DEVNULL)

    def connect(target):
        client = stack.enter_context(socket.create_connection(("127.0.0.1", entry), 2))
        client.sendall(b"a")
        # Freedom redirects observatory HTTP requests to the same test server.
        for _ in range(3):
            peer = stack.enter_context(target.accept()[0])
            first = peer.recv(1)
            if first == b"a":
                return client, peer
            assert first == b"G"
            peer.close()
        raise AssertionError("stream never reached selected outbound")

    socket.setdefaulttimeout(3)
    old, new, control, inbound = (listener() for _ in range(4))
    address = f"127.0.0.1:{port(control)}"
    entry = port(inbound)
    config = dict(
        api=dict(tag="control", listen=address, services=["RoutingService", "HandlerService"]),
        inbounds=[dict(listen="127.0.0.1", port=entry, protocol="dokodemo-door",
                       settings=dict(address="127.0.0.1", port=port(old)))],
        outbounds=[dict(protocol="blackhole", tag="block"), outbound("node-aaaaaaaaaaaaaaaaaaaaaaaa", old)],
        routing=dict(balancers=[dict(tag="auto", selector=["node-"], strategy=dict(type="leastPing"))],
                     rules=[dict(type="field", network="tcp", balancerTag="auto")]),
        observatory=dict(subjectSelector=["node-"], probeURL="http://127.0.0.1:1/", probeInterval="1m"),
    )
    path = pathlib.Path(stack.enter_context(tempfile.TemporaryDirectory()))
    (path / "active.json").write_text(json.dumps(config))
    (path / "add.json").write_text(json.dumps(dict(outbounds=[outbound("node-new", new)])))
    control.close()
    inbound.close()
    core = stack.enter_context(subprocess.Popen(
        ["xray", "run", "-config", path / "active.json"], stdout=subprocess.DEVNULL))
    stack.callback(core.terminate)
    for _ in range(60):
        assert core.poll() is None
        try:
            with socket.create_connection(("127.0.0.1", entry), .1):
                break
        except OSError:
            time.sleep(.05)
    api("bo", "-b", "auto", "node-aaaaaaaaaaaaaaaaaaaaaaaa")
    client, peer = connect(old)
    # A domain-only reload recreates the auto balancer. Recover the stable
    # decision only if it still belongs to this core and this outbound set.
    helper = path / "restore"
    helper.write_text(pathlib.Path("packages/restore-choice").read_text().replace("127.0.0.1:10990", address))
    key = "a" * 24
    (path / "choice").write_text(f"{key} 100\n")
    (path / "selection.json").write_text(json.dumps(dict(id=key,pid=str(core.pid))))
    def restore(pid):
        (path / "pid").write_text(str(pid))
        subprocess.run(["sh", helper], env=dict(os.environ,VEYRA_DIR=str(path),VEYRA_RUN=str(path)),check=True,timeout=6)
        return subprocess.check_output(["xray","api","bi","-s",address,"auto"]).split(b"- Selects:")[0]
    api("adrules", path / "active.json")
    assert b"node-" not in restore(0)
    assert ("node-" + key).encode() in restore(core.pid)
    connect(old)
    api("ado", path / "add.json")
    def activate(tag):
        # Drop the previous override and restrict new requests to this generation.
        route = dict(balancers=[dict(tag="auto", selector=[tag], strategy=dict(type="random"))],
                     rules=config["routing"]["rules"])
        update = path / "route.json"
        update.write_text(json.dumps(dict(routing=route)))
        api("adrules", update)
        api("bo", "-b", "auto", "-r")

    def exchange(stream):
        client, peer = stream
        peer.sendall(b"b")
        assert client.recv(1) == b"b"
        client.sendall(b"c")
        assert peer.recv(1) == b"c"

    activate("node-new")
    candidate = connect(new)
    exchange((client, peer))
    # Simulate failed health confirmation. Roll back without killing either stream.
    activate("node-aaaaaaaaaaaaaaaaaaaaaaaa")
    previous = connect(old)
    exchange(candidate)
    exchange((client, peer))
    activate("node-new")
    exchange(connect(new))
    exchange(previous)
    for sock in previous:
        sock.close()
    # Removing a live outbound closes its TCP connections in Xray 26.12.22.
    client.close()
    peer.close()
    api("rmo", "node-aaaaaaaaaaaaaaaaaaaaaaaa")
    exchange(candidate)
    connect(new)
    print("New connections moved, existing TCP stream survived")
