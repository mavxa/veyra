"""Offline smoke test: curl -> Veyra SOCKS -> Xray XHTTP/TLS -> synthetic HTTP rejection."""

from urllib.parse import quote
import base64, json, os, pathlib, socket, subprocess, tempfile, time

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
        VEYRA_USAGE="1",
        VEYRA_TRACE="1",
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
    if os.getenv("VEYRA_TEST_CLIENT"):
        import threading

        def serve(address, port):
            sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            sock.bind((address, port))

            def echo():
                while True:
                    data, peer = sock.recvfrom(4096)
                    if data == b"veyra":
                        sock.sendto(data, peer)
                        sock.close()
                        return

            threading.Thread(target=echo, daemon=True).start()

        serve("1.1.1.1", 9999)
        server["outbounds"].append(
            {
                "tag": "echo",
                "protocol": "freedom",
                "settings": {"redirect": "1.1.1.1:9999"},
            }
        )
        server["routing"] = {"rules": [{"network": "udp", "outboundTag": "echo"}]}
    mode = os.getenv("VEYRA_TEST_MODE", "stream-one")
    extra_options = {"xPaddingBytes":"100-1000","scMinPostsIntervalMs":"5-10","scMaxEachPostBytes":1000000}
    if mode in ("stream-up", "packet-up"):
        extra_options.update({
            "xPaddingBytes": "32-64", "xPaddingObfsMode": True,
            "xPaddingKey": "x_key", "xPaddingPlacement": "cookie",
            "xPaddingMethod": "tokenish", "sessionIDPlacement": "header",
            "sessionIDKey": "X-Session", "seqPlacement": "cookie", "seqKey": "seq",
        })
        if mode == "packet-up":
            extra_options.update({
                "uplinkDataPlacement": "header", "uplinkDataKey": "X-Data",
                "uplinkHTTPMethod": "OPTIONS", "scMaxEachPostBytes": 16384,
            })
        server["inbounds"][0]["streamSettings"]["xhttpSettings"].update(
            mode=mode, extra=extra_options.copy()
        )
        extra_options["xProxyRole"] = "cdn"
    extra_options["xmux"] = {"maxConcurrency": 6}
    extra = quote(json.dumps(extra_options))
    link = f"vless://{uuid}@127.0.0.1:{port}?type=xhttp&mode={mode}&extra={extra}&security=tls&sni=localhost&path=%2Ftest#DE"
    inbound = server["inbounds"][0]
    stream = inbound["streamSettings"]
    variant = mode
    if mode == "fragment":
        mode = "httpupgrade"
    if mode in ("salamander", "noise"):
        mode = "hysteria"
    if mode in ("ss2022-128", "ss2022-256"):
        mode = "shadowsocks"
    if mode in ("httpupgrade","hysteria"):
        stream.pop("xhttpSettings")
        stream["network"] = mode
        stream[mode+"Settings"] = {"path":"/test"}
        link = f"vless://{uuid}@127.0.0.1:{port}?type=httpupgrade&security=tls&sni=localhost&path=%2Ftest#DE"
    if mode=="hysteria":
        inbound["protocol"]="hysteria"
        inbound["settings"]={"version":2,"users":[{"auth":"demo"}]}
        stream["hysteriaSettings"]={"version":2}
        stream["tlsSettings"]["alpn"]=["h3"]
        link=f"hy2://demo@127.0.0.1:{port}?sni=localhost#DE"
        if variant == "salamander":
            stream["finalmask"]={"udp":[{"type":"salamander","settings":{"password":"fixture+demo"}}]}
            link=link.replace("#DE","&obfs=salamander&obfs-password=fixture%2Bdemo#DE")
    if mode in ("shadowsocks","vmess"):
        inbound["protocol"]=mode
        inbound.pop("streamSettings")
        if mode=="shadowsocks":
            inbound["settings"]={"method":"aes-256-gcm","password":"demo"}
            auth=base64.urlsafe_b64encode(b"aes-256-gcm:demo").decode()
            if variant.startswith("ss2022-"):
                bits=int(variant.split("-")[1])
                key=base64.b64encode(os.urandom(bits//8)).decode()
                method=f"2022-blake3-aes-{bits}-gcm"
                inbound["settings"]={"method":method,"password":key}
                auth=method+":"+quote(key,safe="")
            link=f"ss://{auth}@127.0.0.1:{port}#DE"
        else:
            inbound["settings"]={"clients":[{"id":uuid}]}
            profile={"add":"127.0.0.1","port":str(port),"net":"tcp","id":uuid,"aid":0}
            link="vmess://"+base64.b64encode(json.dumps(profile).encode()).decode()
    if mode in ("http","socks5"):
        inbound.pop("streamSettings")
        inbound["protocol"]="http" if mode=="http" else "socks"
        inbound["settings"]={"accounts":[{"user":"demo","pass":"test@pass"}],"auth":"password"}
        link=f"{mode}://demo:test%40pass@127.0.0.1:{port}#DE"
    reality = os.getenv("VEYRA_TEST_REALITY") == "1"
    if reality:
        assert mode == "stream-up"
        # A separate TLS listener acts as the REALITY origin.
        import copy
        origin = copy.deepcopy(inbound)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            origin["port"] = sock.getsockname()[1]
        assert origin["port"] != port
        target = f"127.0.0.1:{origin['port']}"
        server["inbounds"].append(origin)
        pair = subprocess.check_output(["xray", "x25519"], text=True).splitlines()
        private, public = [line.split(": ", 1)[1] for line in pair[:2]]
        stream = inbound["streamSettings"]
        del stream["tlsSettings"]
        stream.update(security="reality", realitySettings=dict(
            target=target, serverNames=["localhost"], privateKey=private, shortIds=["12345678"]
        ))
        link = link.replace("security=tls", f"security=reality&fp=chrome&pbk={public}&sid=12345678")
    pathlib.Path("server.json").write_text(json.dumps(server))
    one = request("add", links=link)
    assert "fixture" not in json.dumps(one)
    if variant.startswith("ss2022-"):
        assert key not in json.dumps(one)
    if mode not in ("httpupgrade","hysteria","vmess","shadowsocks","http","socks5"):
        assert one["nodes"][0]["xmux"] and one["nodes"][0]["xhttpMode"]==mode
    snapshot = pathlib.Path("state/catalog.json")
    assert snapshot.stat().st_mode & 0o777 == 0o600
    request("import", name="Primary", body="invalid", success=False)
    request("toggle", id=one["nodes"][0]["id"], enabled=False, success=False)
    request("import", name="Primary", body=link, preview=True)
    assert request("list") == one
    request("import", name="Primary", body=link)
    assert request("rollback") == one
    request("backup")
    request("import",name="Temporary",body="trojan://test@example.org:443")
    assert request("restore-backup")==one
    request("import", name="Second", body="trojan://demo@other.example:443")
    assert request("select", id=one["nodes"][0]["id"])["outbounds"] == 1
    assert len(json.loads(subprocess.check_output([cli, "probe-pool"]))["outbounds"]) == 2
    request("rpc", payload=json.dumps({"action": "probe-pool"}), success=False)
    assert request("list")["outbounds"] == 1
    request("favorites", mode="only", ids=[], success=False)
    other=next(n["id"] for n in request("list")["nodes"] if n["id"]!=one["nodes"][0]["id"])
    assert request("favorites",mode="only",ids=[other])["selected"]==one["nodes"][0]["id"]
    assert request("select",id="auto")["outbounds"]==1
    assert len(json.loads(subprocess.check_output([cli, "probe-pool"]))["outbounds"])==2
    request("toggle",id=other,enabled=False,success=False)
    assert request("favorites",mode="prefer",ids=[other])["outbounds"]==2
    request("select",id=one["nodes"][0]["id"])
    request("routes",routes={"proxy":["video.example"],"networks":["192.0.2.1/32","2001:db8::1"],
        "lists":[{"name":"work","interface":"alternate","proxy":["work.example"],"networks":["198.51.100.4/30"]}]})
    if variant in ("fragment","noise"):
        request("transport",id=one["nodes"][0]["id"],options={variant:True})
        profile=json.loads(subprocess.check_output([cli,"probe-pool"]))["outbounds"]
        chosen=next(x for x in profile if x["tag"]=="node-"+one["nodes"][0]["id"])
        net="tcp" if variant=="fragment" else "udp"
        assert chosen["streamSettings"]["finalmask"][net][0]["type"]==variant
    elif variant=="salamander":
        request("transport",id=one["nodes"][0]["id"],options={"noise":True},success=False)
    children = []
    try:
        children.append(subprocess.Popen(["xray", "run", "-config", "server.json"]))
        env=os.environ.copy()
        if env.get("VEYRA_TEST_CLIENT"):
            pathlib.Path("curl").write_text("""#!/bin/sh
echo "$*" >>probes
case "$*" in
 *--socks5*) printf 'HTTP/1.1 204 No Content\\r\\n\\r\\n';;
 *) exit 28;;
esac
""")
            pathlib.Path("curl").chmod(0o700)
            env.update(VEYRA_DETECT="1",PATH=tmp+":"+env["PATH"])
        children.append(subprocess.Popen([cli, "run"],env=env))
        for _ in range(50):
            assert all(p.poll() is None for p in children)
            if request("metrics")["running"]:
                try:
                    with socket.create_connection(("127.0.0.1", 10808), timeout=0.1):
                        break
                except OSError:
                    pass
            time.sleep(0.1)
        else:
            raise AssertionError("Xray did not become ready")
        request("routes",routes={"block":["video.example"]})
        inspected=request("rpc",payload=json.dumps({"action":"inspect","target":"sub.video.example"}))
        assert inspected["saved"]["tag"]=="block"
        assert inspected["active"]["tag"]=="node-"+one["nodes"][0]["id"]
        assert request("match",target="sub.video.example")["tag"]==inspected["active"]["tag"]
        dump=request("dump")
        assert set(dump)=={"rules"} and dump["rules"][-1]["tag"]=="direct"
        assert all(set(row)<=set(("tag","rule","domain","ip","source","network","ruleTag")) for row in dump["rules"])
        request("rollback")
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
        traced=request("inspect",target="veyra.invalid")
        assert traced["observed"][0]["tag"]=="node-"+one["nodes"][0]["id"], traced
        assert traced["observed"][0]["resetToken"] is None
        if mode in ("stream-one", "stream-up", "packet-up", "auto", "hysteria") or variant=="fragment":
            assert traced["observed"][0]["egress"] is None
        assert request("inspect",target="unrelated.invalid")["observed"]==[]
        if not env.get("VEYRA_TEST_CLIENT"):
            assert "detected" not in request("list")
        usage=request("usage")["periods"]
        assert sum(usage[0][one["nodes"][0]["id"]]) > 0
        assert sum(request("usage")["periods"][1][one["nodes"][0]["id"]]) >= sum(usage[1][one["nodes"][0]["id"]])
        print(variant,"loopback OK")
        if client := os.getenv("VEYRA_TEST_CLIENT"):
            pathlib.Path("runtime/health").write_text("active")
            subprocess.run(["nsenter","-t",client,"-n","--","curl","-qs","--noproxy","*","--max-time","4","--resolve","failed.example.org:443:198.51.100.2","https://failed.example.org/"])
            for _ in range(40):
                if request("list").get("detected")==["failed.example.org"]:
                    break
                time.sleep(.1)
            else:
                raise AssertionError(("missing detection",request("metrics"),pathlib.Path("probes").read_text()))
            probes=pathlib.Path("probes").read_text().splitlines()
            assert len(probes)==3 and "--socks5" in probes[1]
            assert all("failed.example.org:443:1.1.1.1" in p for p in probes)
            assert request("inspect",target="failed.example.org")["active"]["tag"].startswith("node-")
            assert request("inspect",target="sub.failed.example.org")["active"]["tag"]=="direct"
            for host,status in [("failed.example.org",b"403"),("sub.failed.example.org",b"200")]:
                got=subprocess.check_output(["nsenter","-t",client,"-n","--","curl","-qsS","--noproxy","*","--max-time","4","-o","/dev/null","-w","%{http_code}","--resolve",f"{host}:8081:198.51.100.2",f"http://{host}:8081/"])
                assert got==status,(host,got)
            saved=pathlib.Path("state/auto-detect.json")
            assert not saved.exists()
            request("guard-result",token=pathlib.Path("runtime/routing.pending").read_text(),ok=True)
            assert json.loads(saved.read_text())==["failed.example.org"]
            assert request("rpc",payload=json.dumps({"action":"forget-auto","host":"failed.example.org"}))["detected"]==[]
            assert json.loads(saved.read_text())==["failed.example.org"]
            request("guard-result",token=pathlib.Path("runtime/routing.pending").read_text(),ok=True)
            assert json.loads(saved.read_text())==[]
            print("Auto Detect, confirmed storage, exact match and manual removal OK")
            for host,expected in [("news.example",b"200"),("sub.video.example",b"403"),("notvideo.example",b"200")]:
                status=subprocess.check_output(["nsenter","-t",client,"-n","--","curl","-qsS","--noproxy","*","--max-time","5","-o","/dev/null","-w","%{http_code}","--resolve",f"{host}:8081:198.51.100.2",f"http://{host}:8081/"])
                assert status==expected,(host,status)
            print("Selective domain and unlisted direct route OK")
            # Count direct handshakes at the WAN boundary. No TLS server needed.
            assert os.readlink("/proc/self/ns/net") == os.environ["VEYRA_TEST_NS"]
            subprocess.run(["nft","-f","-"],input=b"""
table inet handshake {
 chain out {
  type filter hook output priority filter; policy accept;
  ip daddr 198.51.100.2 th dport 443 counter
 }
}
""",check=True)
            def direct_packets():
                report=json.loads(subprocess.check_output(["nft","-j","list","chain","inet","handshake","out"]))
                return next(e["counter"]["packets"] for r in report["nftables"] if "rule" in r for e in r["rule"]["expr"] if "counter" in e)
            def sent():
                return request("usage")["periods"][1][one["nodes"][0]["id"]][0]
            options=["--http1.1"]
            if b"HTTP3" in subprocess.check_output(["curl","-V"]):
                options.append("--http3-only")
            for option in options:
                for host,proxy in [("news.example",False),("sub.video.example",True)]:
                    before,up=direct_packets(),sent()
                    subprocess.run(["nsenter","-t",client,"-n","--","curl","-qs",option,"--noproxy","*","--max-time","2","--resolve",f"{host}:443:198.51.100.2",f"https://{host}/"],stdout=subprocess.DEVNULL)
                    time.sleep(.15)
                    assert (direct_packets()>before)==(not proxy),(option,host,"direct")
                    assert (sent()>up)==proxy,(option,host,"proxy")
                print("Selective SNI",option,"OK")
            def bound(host):
                return subprocess.run(["nsenter","-t",client,"-n","--","curl","-qs","--noproxy","*","--max-time","2","-o","/dev/null","-w","%{http_code}","--resolve",f"{host}:8081:198.51.100.2",f"http://{host}:8081/bound"], capture_output=True).stdout
            assert bound("news.example")==b"404"
            assert bound("work.example")==b"200"
            observed=request("inspect",target="work.example")["observed"]
            assert observed and observed[0]["tag"]=="iface-alternate", observed
            assert observed[0]["egress"]=="alternate", observed
            assert request("inspect",target="news.example")["observed"][0]["egress"]=="uplink"
            assert any(event["policy"]=="work" and event["tag"]=="iface-alternate" for event in request("decisions"))
            assert os.readlink("/proc/self/ns/net") == os.environ["VEYRA_TEST_NS"]
            subprocess.run(["ip","link","set","alternate","down"],check=True)
            assert bound("work.example")==b"000"
            assert request("inspect",target="work.example")["observed"][0]["egress"] is None
            assert bound("news.example")==b"404"
            subprocess.run(["ip","link","set","alternate","up"],check=True)
            assert bound("work.example")==b"200"
            observed=request("inspect",target="work.example")["observed"]
            assert observed and observed[0]["tag"]=="iface-alternate", observed
            assert request("inspect",target="news.example")["observed"][0]["tag"]=="direct"
            assert request("inspect",target="work.example",device="10.77.0.2")["observed"][0]["tag"]=="iface-alternate"
            assert request("inspect",target="work.example",device="10.77.0.3")["observed"]==[]
            print("Interface routing, loss and recovery OK")
            # Two concurrent requests with the same destination. Leave the
            # last header open until after the single socket has been reset.
            # Use a LAN client so the Xray decision is the bound freedom outbound.
            with subprocess.Popen(["nsenter","-t",client,"-n","--","python3","-u","-c",r"""
import socket
def hold():
    s=socket.create_connection(("198.51.100.2",8081),4)
    s.sendall(b"GET /bound HTTP/1.1\r\nHost: work.example\r\nX-Hold: ")
    return s
a=hold()
print("first")
input()
b=hold()
print("second")
input()
try:
    assert not a.recv(1)
except ConnectionResetError:
    pass
b.sendall(b"ok\r\n\r\n")
assert b"200" in b.recv(128)
"""],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as peer:
                assert peer.stdout.readline().strip()=="first"
                def held(skip=None):
                    for _ in range(40):
                        events=request("inspect",target="work.example",device="10.77.0.2")["observed"]
                        if events and events[0].get("resetToken") and events[0]["resetToken"]!=skip:
                            return events[0]["resetToken"]
                        time.sleep(.05)
                    raise AssertionError(events)
                first=held()
                peer.stdin.write("\n")
                peer.stdin.flush()
                assert peer.stdout.readline().strip()=="second"
                second=held(first)
                def reset(token,confirm,ok):
                    return request("rpc",success=ok,payload=json.dumps(dict(action="reset-flow",token=token,confirm=confirm)))
                reset(first,False,False)
                reset("0"*16,True,False)
                assert reset(first,True,True)["reset"]
                reset(first,True,False)
                peer.stdin.write("\n")
                peer.stdin.flush()
                assert peer.wait(timeout=6)==0
            reset(second,True,False)
            print("Confirmed egress, exact TCP reset, independent stream and stale token OK")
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
            v6 = subprocess.check_output(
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
                    "http://[2001:db8::1]/",
                ]
            )
            assert v6 == b"403", v6
            print("Dual-stack LAN TProxy over XHTTP OK")
            subprocess.run(
                [
                    "nsenter",
                    "-t",
                    client,
                    "-n",
                    "--",
                    "python3",
                    "-c",
                    """
import socket
for host,port in [("198.51.100.2",30120),("192.0.2.1",9999), ("198.51.100.4",9998)]:
 with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as sock:
    sock.settimeout(4)
    sock.connect((host,port))
    sock.send(b"veyra")
    assert sock.recv(32)==b"veyra"
    print("UDP round trip",port,flush=True)
""",
                ],
                check=True,
            )
    finally:
        for p in children:
            p.terminate()
            p.wait(timeout=3)
