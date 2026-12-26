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
