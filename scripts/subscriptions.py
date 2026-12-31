"""Exercise the CLI with synthetic feeds, stubbed downloads, no secrets in argv."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

cli = Path(__file__).resolve().parents[1] / "backend/target/debug/veyra"

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    os.environ.update(VEYRA_DIR=tmp, VEYRA_RUN=tmp + "/run", PATH=tmp + ":" + os.environ["PATH"])
    curl = root / "curl"
    curl.write_text("""#!/bin/sh
case "$(cat)" in
  *first-agent*first-secret*) printf 'trojan://first-secret@example.org:443#One\\n200:\\n' ;;
  *second-agent*second-secret*) printf 'trojan://second-secret@example.org:443#Two\\n200:\\n' ;;
  *) exit 28 ;;
esac
""")
    curl.chmod(0o700)

    def call(action, **data):
        p = subprocess.run([cli,"rpc"], input=json.dumps(dict(payload=json.dumps(dict(action=action, **data)))), capture_output=True,text=True,timeout=8)
        assert "secret" not in p.stdout and "agent" not in p.stdout
        return json.loads(p.stdout)

    # Decimal dotted addresses are not allowed for feed URLs. Use a public
    # hostname for the normal resolver check. All downloads hit the stub.
    def add(name):
        return call("subscribe", name=name, url="https://example.org/"+name+"-secret", agent=name+"-agent")
    assert add("first")["outbounds"]==1
    before=(root/"catalog.json").read_bytes()
    assert add("offline")["error"]=="fetch"
    assert before==(root/"catalog.json").read_bytes()
    assert add("second")["outbounds"]==2
    assert call("subscribe",name="Other",url="https://EXAMPLE.ORG/first-secret")["error"]=="duplicate subscription"
    result=call("refresh",name="first")
    assert result["outbounds"]==2
    first,second=result["sources"]
    assert call("unsubscribe",name="first",updated=first["updated"])["sources"]==[second]
    assert call("rollback")["outbounds"]==2
    print("Multiple subscriptions, partial failure, redaction, refresh, removal and rollback OK")
