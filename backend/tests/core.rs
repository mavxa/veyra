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
