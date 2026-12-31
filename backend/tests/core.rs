use veyra::{engine, parser};
#[test]
fn native_config() {
    let mut out = vec![];
    for net in ["raw", "splithttp", "ws", "grpc"] {
        let input = format!(
            "vless://00000000-0000-4000-8000-000000000001@example.org:443?security=tls&type={net}&path=%2Fa&encryption=none#DE"
        );
        let (_, uri) = parser::profiles(&input).unwrap().remove(0);
        out.push(engine::outbound(&uri, &format!("node-{net}")).unwrap());
    }
    let (_, uri) = parser::profiles("trojan://demo%20password@example.org:443#FR")
        .unwrap()
        .remove(0);
    out.push(engine::outbound(&uri, "node-trojan").unwrap());
    let (_,reality)=parser::profiles("vless://00000000-0000-4000-8000-000000000001@example.org:443?security=reality&sni=example.org&pbk=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAE&sid=1234&type=xhttp&path=%2Fa#Reality").unwrap().remove(0);
    out.push(engine::outbound(&reality, "node-reality").unwrap());
    for link in [
        "hy2://p%40ss@example.org:443?sni=example.org",
        "trojan://demo@example.org:443?type=httpupgrade&path=%2Fa",
        "trojan://demo@example.org:443?type=xhttp&mode=stream-up&extra=%7B%22xPaddingBytes%22:%22100-1000%22,%22xmux%22:%7B%22maxConcurrency%22:6%7D%7D",
        "trojan://demo@example.org:443?type=xhttp&mode=packet-up&extra=%7B%22uplinkDataPlacement%22:%22header%22,%22uplinkHTTPMethod%22:%22GET%22%7D",
    ] {
        let (_, uri) = parser::profiles(link).unwrap().remove(0);
        out.push(engine::outbound(&uri, &format!("node-{}", out.len())).unwrap());
    }
    assert_eq!(out[6]["streamSettings"]["hysteriaSettings"]["auth"], "p@ss");
    assert_eq!(
        out[8]["streamSettings"]["xhttpSettings"]["extra"]["xmux"]["maxConcurrency"],
        6
    );
    use base64::prelude::*;
    let vm = serde_json::json!({"v":"2","add":"example.org","id":"00000000-0000-4000-8000-000000000001","port":"443","net":"ws","tls":"tls","path":"/ws","ps":"DE Test"});
    for link in [
        format!(
            "ss://{}@example.org:443#SE",
            BASE64_URL_SAFE_NO_PAD.encode("aes-256-gcm:p@ss:word")
        ),
        format!(
            "ss://{}",
            BASE64_STANDARD.encode("chacha20-ietf-poly1305:test@example.org:443")
        ),
        format!("vmess://{}", BASE64_STANDARD.encode(vm.to_string())),
    ] {
        let (row, u) = parser::profiles(&link).unwrap().remove(0);
        assert!(row["enabled"] == true);
        assert!(!row.to_string().contains("word"));
        out.push(engine::outbound(&u, &format!("node-{}", out.len())).unwrap());
    }
    assert_eq!(out[10]["settings"]["password"], "p@ss:word");
    assert_eq!(out[12]["streamSettings"]["wsSettings"]["path"], "/ws");
    let mut cfg = engine::config(
        out,
        &engine::Routes {
            block: vec!["ads.example".into()],
            direct: vec!["local.example".into()],
            proxy: vec!["video.example".into()],
            networks: vec!["192.0.2.0/24".into()],
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        cfg["outbounds"][1]["streamSettings"]["xhttpSettings"]["path"],
        "/a"
    );
    assert_eq!(cfg["outbounds"][4]["settings"]["password"], "demo password");
    assert!(engine::config(vec![], &Default::default()).is_err());
    assert_eq!(cfg["routing"]["rules"][0]["outboundTag"], "block");
    assert_eq!(cfg["routing"]["rules"][2]["balancerTag"], "auto");
    assert!(
        engine::Routes {
            block: vec!["regexp:.*".into()],
            ..Default::default()
        }
        .validate()
        .is_err()
    );
    assert!(engine::tproxy(&mut cfg, [0, 0, 0, 0].into()).is_err());
    engine::tproxy(&mut cfg, [10, 77, 0, 1].into()).unwrap();
    assert_eq!(
        cfg["routing"]["rules"][2]["inboundTag"],
        serde_json::json!(["local"])
    );
    if let Ok(path) = std::env::var("XRAY") {
        use std::{
            io::Write,
            process::{Command, Stdio},
        };
        let mut child = Command::new(path)
            .args(["run", "-test", "-config", "stdin:"])
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(cfg.to_string().as_bytes())
            .unwrap();
        assert!(child.wait().unwrap().success());
    }
}

#[test]
fn selective_defaults() {
    let cfg = engine::config(
        vec![serde_json::json!({"tag":"node-test"})],
        &Default::default(),
    )
    .unwrap();
    let rules = cfg["routing"]["rules"].as_array().unwrap();
    assert_eq!(rules.last().unwrap()["outboundTag"], "direct");
    assert_eq!(rules[0]["inboundTag"], serde_json::json!(["local"]));
    for ip in ["0.0.0.0/0", "::/0", "1.2.3.4/33", "geosite:all"] {
        assert!(
            engine::Routes {
                networks: vec![ip.into()],
                ..Default::default()
            }
            .validate()
            .is_err()
        );
    }
}
#[test]
fn xhttp_normalizes_json_without_importing_arbitrary_streams() {
    use serde_json::json;
    let mut profile = json!({"protocol":"trojan","settings":{"address":"example.org","password":"demo","port":443},"streamSettings":{"security":"tls","network":"xhttp","xhttpSettings":{"path":"/","scMaxEachPostBytes":1000000,"scMinPostsIntervalMs":"5-10","noGRPCHeader":false}}});
    let parse = |p: &serde_json::Value| {
        let (_, uri) = parser::profiles(&p.to_string()).unwrap().remove(0);
        engine::outbound(&uri, "node")
    };
    assert_eq!(
        parse(&profile).unwrap()["streamSettings"]["xhttpSettings"]["extra"]["scMinPostsIntervalMs"],
        "5-10"
    );
    for extra in [
        json!({"downloadSettings":{"sockopt":{"dialerProxy":"local"}}}),
        json!({"xmux":{"maxConcurrency":2,"maxConnections":1}}),
        json!({"xPaddingBytes":"100-2"}),
        json!({"headers":{"Host":"example.org"}}),
        json!({"uplinkHTTPMethod":"GET"}),
    ] {
        profile["streamSettings"]["xhttpSettings"]["extra"] = extra;
        assert!(parse(&profile).is_err());
    }
}
#[test]
fn separate_lists() {
    let mut routes:engine::Routes=serde_json::from_value(serde_json::json!({"proxy":["own.example"],"lists":[{"name":"import","proxy":["list.example","own.example"],"networks":["192.0.2.0/24"]}]})).unwrap();
    let cfg = engine::config(vec![serde_json::json!({"tag":"node-test"})], &routes).unwrap();
    assert_eq!(
        cfg["routing"]["rules"][1]["domain"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(cfg["routing"]["rules"][2]["ip"][0], "192.0.2.0/24");
    assert_eq!(routes.proxy.len(), 1);
    routes.lists[0].networks.push("0.0.0.0/0".into());
    assert!(routes.validate().is_err());
}
#[test]
fn list_groups() {
    use serde_json::json;
    let a = "a".repeat(24);
    let b = "b".repeat(24);
    let mut routes:engine::Routes=serde_json::from_value(json!({"direct":["local.example"],"lists":[{"name":"video","proxy":["video.example"],"networks":["192.0.2.0/24"]}],"groups":[{"name":"Media","strategy":"leastPing","members":[a,b],"lists":["video"]}]})).unwrap();
    let node = |id: &str| json!({"tag":format!("node-{id}"),"protocol":"freedom"});
    for strategy in ["leastPing", "leastLoad", "roundRobin", "random"] {
        routes.groups[0].strategy = strategy.into();
        let cfg = engine::config(vec![node(&a), node(&b)], &routes).unwrap();
        let rules = &cfg["routing"]["rules"];
        assert_eq!(rules[0]["outboundTag"], "direct");
        assert_eq!(rules[2]["balancerTag"], "group-0");
        assert_eq!(rules[3]["balancerTag"], "group-0");
        assert_eq!(cfg["routing"]["balancers"][1]["strategy"]["type"], strategy);
        if strategy == "leastLoad" {
            assert_eq!(
                cfg["routing"]["balancers"][1]["strategy"]["settings"]["expected"],
                2
            );
        }
        if let Ok(path) = std::env::var("XRAY") {
            use std::{
                io::Write,
                process::{Command, Stdio},
            };
            let mut child = Command::new(path)
                .args(["run", "-test", "-config", "stdin:"])
                .stdin(Stdio::piped())
                .spawn()
                .unwrap();
            child
                .stdin
                .take()
                .unwrap()
                .write_all(cfg.to_string().as_bytes())
                .unwrap();
            assert!(child.wait().unwrap().success());
        }
    }
    let cfg = engine::config(vec![node(&a)], &routes).unwrap();
    assert_eq!(
        cfg["routing"]["rules"][2]["outboundTag"],
        format!("node-{a}")
    );
    let cfg = engine::config(vec![node("other")], &routes).unwrap();
    assert_eq!(cfg["routing"]["rules"][2]["outboundTag"], "block");
    routes.groups[0].lists.push("video".into());
    assert!(routes.validate().is_err());
}

#[test]
fn disabled_lists_do_not_remove_manual_rules() {
    let routes:engine::Routes=serde_json::from_value(serde_json::json!({"proxy":["own.example"],"lists":[{"name":"import","disabled":true,"proxy":["list.example","own.example"],"networks":["192.0.2.0/24"]}]})).unwrap();
    let cfg = engine::config(vec![serde_json::json!({"tag":"node-test"})], &routes).unwrap();
    for (target, tag) in [
        ("own.example", "node-test"),
        ("list.example", "direct"),
        ("192.0.2.1", "direct"),
    ] {
        assert_eq!(
            veyra::inspect::inspect(&cfg, &serde_json::json!({"target":target})).unwrap()["tag"],
            tag
        );
    }
}

#[test]
fn reserve_groups() {
    use serde_json::json;
    let ids = ["a".repeat(24), "b".repeat(24), "c".repeat(24)];
    let mut routes: engine::Routes = serde_json::from_value(
        json!({"lists":[{"name":"video","proxy":["video.example"],"networks":[]}],"groups":[
 {"name":"Media","strategy":"leastPing","members":[ids[0]],"reserve":"Backup","lists":["video"]},
 {"name":"Backup","strategy":"leastPing","members":[ids[1],ids[2]],"lists":[]}]}),
    )
    .unwrap();
    let nodes: Vec<_> = ids
        .iter()
        .map(|id| json!({"tag":format!("node-{id}"),"protocol":"freedom"}))
        .collect();
    let cfg = engine::config(nodes.clone(), &routes).unwrap();
    assert_eq!(cfg["routing"]["balancers"][1]["fallbackTag"], "reserve-1");
    assert_eq!(cfg["routing"]["rules"][0]["balancerTag"], "group-1");
    let cfg = engine::config(nodes[1..2].to_vec(), &routes).unwrap();
    assert_eq!(
        cfg["routing"]["rules"][1]["outboundTag"],
        format!("node-{}", ids[1])
    );
    let cfg = engine::config(vec![json!({"tag":"node-other"})], &routes).unwrap();
    assert_eq!(cfg["routing"]["rules"][1]["outboundTag"], "block");
    routes.group_fail_open = true;
    let cfg = engine::config(nodes[..2].to_vec(), &routes).unwrap();
    assert_eq!(cfg["routing"]["balancers"][1]["fallbackTag"], "reserve-1");
    assert_eq!(cfg["routing"]["balancers"][2]["fallbackTag"], "direct");
    let cfg = engine::config(nodes[..1].to_vec(), &routes).unwrap();
    assert_eq!(cfg["routing"]["balancers"][1]["fallbackTag"], "direct");
    assert!(cfg["observatory"].is_object());
    let cfg = engine::config(vec![json!({"tag":"node-other"})], &routes).unwrap();
    assert_eq!(cfg["routing"]["rules"][1]["outboundTag"], "direct");
    routes.groups[1].reserve = Some("Media".into());
    assert!(routes.validate().is_err());
    routes.groups[1].reserve = None;
    routes.groups[0].reserve = Some("missing".into());
    assert!(routes.validate().is_err());
}

#[test]
fn interface_lists() {
    use serde_json::json;
    let mut routes:engine::Routes=serde_json::from_value(json!({
        "lists":[{"name":"work","interface":"wg0","proxy":[".Work.example"],"networks":["192.0.2.0/24","2001:db8::/32"]},
        {"name":"video","interface":"wg0","proxy":["video.example"],"networks":[]}],
        "proxy":["normal.example"]
    })).unwrap();
    let nodes = vec![json!({"tag":"node-default","protocol":"freedom"})];
    let cfg = engine::config(nodes.clone(), &routes).unwrap();
    let out = cfg["outbounds"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|o| o["tag"] == "iface-wg0")
        .collect::<Vec<_>>();
    assert_eq!(out.len(), 1);
    assert_eq!(out[0]["streamSettings"]["sockopt"]["interface"], "wg0");
    for (target, tag) in [
        ("sub.work.example", "iface-wg0"),
        ("192.0.2.4", "iface-wg0"),
        ("2001:db8::1", "iface-wg0"),
        ("normal.example", "node-default"),
        ("unlisted.example", "direct"),
    ] {
        assert_eq!(
            veyra::inspect::inspect(&cfg, &json!({"target":target})).unwrap()["tag"],
            tag
        );
    }
    routes.lists[0].disabled = true;
    let cfg = engine::config(nodes, &routes).unwrap();
    assert_eq!(
        veyra::inspect::inspect(&cfg, &json!({"target":"work.example"})).unwrap()["tag"],
        "direct"
    );
    for bad in ["", "lo", "../wan", "wan 1", "0123456789abcdef"] {
        routes.lists[0].interface = Some(bad.into());
        assert_eq!(routes.validate(), Err("invalid interface"));
    }
    routes.lists[0].interface = Some("wg0".into());
    routes.groups.push(
        serde_json::from_value(
            json!({"name":"g","members":["a".repeat(24)],"lists":["work"],"strategy":"random"}),
        )
        .unwrap(),
    );
    assert_eq!(routes.validate(), Err("invalid group"));
}

#[test]
fn reject_incomplete_transport_credentials() {
    for link in [
        "ss://2022-blake3-aes-128-gcm:invalid@example.org:443",
        "ss://2022-blake3-aes-256-gcm:AAAAAAAAAAAAAAAAAAAAAA%3D%3D@example.org:443",
        "ss://aes-128-gcm:test@example.org:443?security=tls",
        "hy2://demo@example.org:443?obfs=salamander",
        "hy2://demo@example.org:443?obfs-password=demo",
        "hy2://demo@example.org:443?obfs=other&obfs-password=demo",
        "hy2://demo@example.org:443?obfs=salamander&obfs-password=test%0A",
        "hy2://demo@example.org:443?allowInsecure=1",
    ] {
        let (_, uri) = parser::profiles(link).unwrap().remove(0);
        assert!(engine::outbound(&uri, "node-test").is_err());
    }
}
