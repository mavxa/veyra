use serde_json::json;
use veyra::catalog::Catalog;
fn key(i: u8) -> String {
    format!("trojan://synthetic-{i}@example.org:443#DE-{i}")
}
#[test]
fn refresh_keeps_seven_keys_and_filters_without_leaks() {
    let mut c = Catalog::default();
    let links = (0..7).map(key).collect::<Vec<_>>().join("\n");
    c.change("add", &json!({"links":links}), 1).unwrap();
    let import = |body: String| json!({"name":"Primary","body":body});
    c.change("import", &import(format!("{}\n{}", key(1), key(8))), 2)
        .unwrap();
    let (report, nodes) = c.build().unwrap();
    assert_eq!(nodes.len(), 8);
    assert!(!report.to_string().contains("synthetic-"));
    let id = &report["nodes"][0]["id"];
    c.change("toggle", &json!({"id":id,"enabled":false}), 3)
        .unwrap();
    c.change(
        "policy",
        &json!({"name":"Primary","hours":6,"exclude":["lte"],"countries":["ru"]}),
        4,
    )
    .unwrap();
    c.change(
        "import",
        &import(format!(
            "{}\n{}\n{}\n{}",
            key(1),
            key(9),
            key(10).replace("DE", "RU"),
            key(11).replace("DE", "LTE")
        )),
        5,
    )
    .unwrap();
    let (report, nodes) = c.build().unwrap();
    assert_eq!(nodes.len(), 7);
    assert_eq!(report["sources"][0]["count"], 7);
    assert_eq!(report["nodes"][0]["enabled"], false);
    assert_eq!(report["nodes"][9]["reason"], "excluded");
    assert_eq!(report["nodes"][10]["reason"], "excluded");
    assert!(c.change("import", &import("bad".into()), 6).is_err());
    assert_eq!(c.build().unwrap().0, report);
}

#[test]
fn rotating_credentials_preserves_preferences_and_manual_copy() {
    let mut c = Catalog::default();
    let body = format!("{}\n{}\n{}", key(1), key(2), key(3));
    c.change("add", &json!({"links":key(1)}), 1).unwrap();
    c.change("import", &json!({"name":"A","body":body}), 2)
        .unwrap();
    let rows = c.build().unwrap().0["nodes"].clone();
    c.change(
        "favorites",
        &json!({"mode":"only","ids":[rows[1]["id"],rows[2]["id"]]}),
        3,
    )
    .unwrap();
    c.change("toggle", &json!({"id":rows[3]["id"],"enabled":false}), 4)
        .unwrap();
    c.change("select", &json!({"id":rows[2]["id"]}), 5).unwrap();
    c.change("routes",&json!({"routes":{"lists":[{"name":"video","proxy":["video.example"],"networks":[]}],"groups":[{"name":"g","lists":["video"],"members":[rows[2]["id"]],"strategy":"leastPing"}]}}),6).unwrap();
    let rotated = body
        .lines()
        .rev()
        .collect::<Vec<_>>()
        .join("\n")
        .replace("synthetic-", "new-");
    c.change("import", &json!({"name":"A","body":rotated}), 7)
        .unwrap();
    let (report, nodes) = c.build().unwrap();
    let favorites = report["favorites"].as_array().unwrap();
    let current = &report["nodes"];
    assert_eq!(current[0]["id"], rows[0]["id"]);
    assert_ne!(current[2]["id"], rows[2]["id"]);
    assert_eq!(favorites.len(), 3);
    for i in [0, 2, 3] {
        assert!(favorites.contains(&current[i]["id"]));
    }
    assert!(!favorites.contains(&rows[2]["id"]));
    assert_eq!(report["selected"], current[2]["id"]);
    assert_eq!(
        report["routes"]["groups"][0]["members"][0],
        current[2]["id"]
    );
    assert_eq!(current[1]["enabled"], false);
    assert_eq!(nodes.len(), 1);
    assert!(!report.to_string().contains("new-"));
}

#[test]
fn ambiguous_names_and_other_hosts_never_inherit_stars() {
    for body in [
        "trojan://replacement@other.example:443#DE-1",
        "trojan://replacement@example.org:443?type=ws#DE-1",
        "trojan://new1@example.org:443#DE-1\ntrojan://new2@example.org:443#DE-1",
    ] {
        let mut c = Catalog::default();
        c.change("import", &json!({"name":"A","body":key(1)}), 1)
            .unwrap();
        let id = c.build().unwrap().0["nodes"][0]["id"].clone();
        c.change("favorites", &json!({"mode":"prefer","ids":[id]}), 2)
            .unwrap();
        c.change("import", &json!({"name":"A","body":body}), 3)
            .unwrap();
        assert_eq!(c.build().unwrap().0["favorites"], json!([id]));
    }
}

#[test]
fn only_pool_survives_repeated_vless_rotation() {
    let mut c = Catalog::default();
    for i in 1..=4 {
        let body = format!(
            "vless://00000000-0000-4000-8000-{i:012}@de.example:443?type=grpc&security=tls#DE"
        );
        c.change("import", &json!({"name":"A","body":body}), i)
            .unwrap();
        let report = c.build().unwrap().0;
        let id = &report["nodes"][0]["id"];
        if i == 1 {
            c.change("favorites", &json!({"mode":"only","ids":[id]}), 2)
                .unwrap();
        } else {
            assert_eq!(report["favorites"], json!([id]));
            assert_eq!(report["outbounds"], 1);
        }
    }
}

#[test]
fn recover_only_missing_stars_without_restoring_old_settings() {
    let mut previous = Catalog::default();
    previous
        .change("import", &json!({"name":"A","body":key(1)}), 1)
        .unwrap();
    let old = previous.build().unwrap().0["nodes"][0]["id"].clone();
    let mut current = Catalog::default();
    current
        .change(
            "import",
            &json!({"name":"A","body":key(1).replace("synthetic","rotated")}),
            2,
        )
        .unwrap();
    current.change("add", &json!({"links":key(4)}), 3).unwrap();
    let report = current.build().unwrap().0;
    let manual = &report["nodes"][0]["id"];
    let new = &report["nodes"][1]["id"];
    current
        .change("favorites", &json!({"mode":"prefer","ids":[manual,old]}), 4)
        .unwrap();
    let stale = current.build().unwrap().0["favorites"].clone();
    current.restore_favorites(&previous).unwrap();
    let result = current.build().unwrap().0;
    assert_eq!(result["nodes"], report["nodes"]);
    assert_eq!(result["favoriteMode"], "prefer");
    let ids = result["favorites"].as_array().unwrap();
    assert!(ids.contains(new) && ids.contains(manual) && !ids.contains(&old));
    assert!(current.restore_favorites(&previous).is_err());
    assert_eq!(
        current.change(
            "favorites",
            &json!({"ids":[old],"mode":"all","expected":stale}),
            5
        ),
        Err("state changed")
    );
}

#[test]
fn suffix_masks_in_manual_and_file_rules() {
    let mut c = Catalog::default();
    c.change("add", &json!({"links":key(1)}), 1).unwrap();
    c.change("routes",&json!({"routes":{"proxy":["*.Example.org.", "example.org"],"block":["*.ads.example.org"],"direct":["*.local.example.org"],"lists":[{"name":"work","proxy":["*.office.test"],"networks":[]}]}}),2).unwrap();
    let (report, nodes) = c.build().unwrap();
    assert_eq!(report["routes"]["proxy"], json!(["example.org"]));
    let cfg = veyra::engine::config(nodes, &c.routes).unwrap();
    for host in [
        "example.org",
        "a.b.example.org",
        "*.example.org",
        "test.office.test",
    ] {
        assert!(
            veyra::inspect::inspect(&cfg, &json!({"target":host})).unwrap()["tag"]
                .as_str()
                .unwrap()
                .starts_with("node-")
        );
    }
    for (target, tag) in [
        ("badexample.org", "direct"),
        ("ads.example.org", "block"),
        ("sub.local.example.org", "direct"),
    ] {
        assert_eq!(
            veyra::inspect::inspect(&cfg, &json!({"target":target})).unwrap()["tag"],
            tag
        );
    }
    for bad in ["*", "*.*.example.org", "a*.example.org", "*..example.org"] {
        assert!(
            c.change("routes", &json!({"routes":{"proxy":[bad]}}), 3)
                .is_err()
        );
    }
}
#[test]
fn source_routes() {
    use veyra::{engine, inspect};
    let mut c = Catalog::default();
    c.change("add", &json!({"links":key(1)}), 1).unwrap();
    c.change("routes",&json!({"routes":{"bypass_devices":["192.168.3.0/24"],"proxy":["video.example"],"lists":[{"name":"office","proxy":[],"networks":[],"sources":["fd01::/64"],"interface":"wg0"}]}}),2).unwrap();
    let cfg = engine::config(c.build().unwrap().1, &c.routes).unwrap();
    for (device, tag) in [("fd01::1", "iface-wg0"), ("192.168.3.14", "direct")] {
        assert_eq!(
            inspect::inspect(&cfg, &json!({"target":"video.example","device":device})).unwrap()["tag"],
            tag
        );
    }
    for bad in ["10.0.0.0/7", "fc00::/6", "8.8.8.8", "192.168.1.1/24"] {
        assert!(
            c.change(
                "routes",
                &json!({"routes":{"proxy_devices":[bad],"bypass_devices":["192.168.1.2"]}}),
                3
            )
            .is_err()
        );
    }
}
#[test]
fn external_proxy_credentials_stay_private() {
    let mut c = Catalog::default();
    for scheme in ["http", "socks5"] {
        c.change(
            "add",
            &json!({"links":format!("{scheme}://local:synth%40pass@example.org:8080#Demo")}),
            1,
        )
        .unwrap();
    }
    let (report, nodes) = c.build().unwrap();
    assert_eq!(nodes.len(), 2);
    assert!(!report.to_string().contains("synth"));
    for node in nodes {
        assert_eq!(node["settings"]["pass"], "synth@pass");
    }
    assert!(
        veyra::feed::download_as("https://example.org/", None, Some("demo\r\nX: bad")).is_err()
    );
}
#[test]
fn geo_categories_are_native_and_do_not_fake_a_match() {
    use veyra::{engine, inspect};
    let mut c = Catalog::default();
    c.change("add", &json!({"links":key(1)}), 1).unwrap();
    c.change(
        "routes",
        &json!({"routes":{"proxy":["geosite:youtube"],"networks":["geoip:de"]}}),
        2,
    )
    .unwrap();
    let cfg = engine::config(c.build().unwrap().1, &c.routes).unwrap();
    assert_eq!(cfg["routing"]["rules"][1]["domain"][0], "geosite:youtube");
    assert_eq!(cfg["routing"]["rules"][2]["ip"][0], "geoip:de");
    for target in ["video.example", "192.0.2.1"] {
        assert_eq!(
            inspect::inspect(&cfg, &json!({"target":target})).unwrap()["geoUnknown"],
            true
        );
    }
    for bad in ["geosite:", "geosite:../foo", "geosite:a:b", "ext:foo"] {
        assert!(
            c.change("routes", &json!({"routes":{"proxy":[bad]}}), 3)
                .is_err()
        );
    }
}

#[test]
fn route_capacity_and_boundaries() {
    let mut routes = veyra::engine::Routes {
        proxy: (0..100_000)
            .map(|i| format!("service-{i}.example.org"))
            .collect(),
        ..Default::default()
    };
    routes.validate().unwrap();
    routes.proxy.push("overflow.example.org".into());
    assert_eq!(routes.validate(), Err("route limit"));
    routes.proxy = vec![format!("{}.example.org", "a".repeat(55)); 70_000];
    assert_eq!(routes.validate(), Err("route limit"));
    let mut c = Catalog::default();
    let mut lists: Vec<_> = (0..256)
        .map(|i| json!({"name":format!("list-{i}"),"proxy":[],"networks":[]}))
        .collect();
    c.change("routes", &json!({"routes":{"lists":lists}}), 1)
        .unwrap();
    lists.push(json!({"name":"extra","proxy":[],"networks":[]}));
    assert_eq!(
        c.change("routes", &json!({"routes":{"lists":lists}}), 2),
        Err("route limit")
    );
}

#[test]
fn transport_follows_both_credential_rotations_and_keeps_pinned_hop_private() {
    let mut c = Catalog::default();
    let body = "trojan://synthetic-one@first.example.org:443#First\ntrojan://synthetic-two@second.example.org:443#Last";
    c.change("import", &json!({"name":"A","body":body}), 1)
        .unwrap();
    let original = c.build().unwrap().0;
    let first = &original["nodes"][0]["id"];
    let last = &original["nodes"][1]["id"];
    c.change(
        "transport",
        &json!({"id":last,"options":{"via":first,"mux":4,"fingerprint":"chrome"}}),
        2,
    )
    .unwrap();
    c.change("select", &json!({"id":last}), 3).unwrap();
    c.change(
        "import",
        &json!({"name":"A","body":body.replace("synthetic","replacement")}),
        4,
    )
    .unwrap();
    let (report, nodes) = c.build().unwrap();
    assert_eq!(report["outbounds"], 1);
    let next = &report["nodes"][0]["id"];
    assert_ne!(next, first);
    assert_ne!(&report["selected"], last);
    assert_eq!(report["nodes"][1]["options"]["via"], *next);
    assert_eq!(nodes[0]["mux"]["concurrency"], 4);
    assert_eq!(
        nodes[0]["streamSettings"]["tlsSettings"]["fingerprint"],
        "chrome"
    );
    assert_eq!(nodes[1]["tag"], format!("hop-{}", next.as_str().unwrap()));
    assert_eq!(
        nodes[0]["streamSettings"]["sockopt"]["dialerProxy"],
        nodes[1]["tag"]
    );
    let cfg = veyra::engine::config(nodes, &c.routes).unwrap();
    assert!(cfg["routing"]["balancers"].is_null());
    assert!(!report.to_string().contains("replacement"));
}

#[test]
fn chain_snapshot_requires_compatible_reader_and_recovers_missing_profiles() {
    let mut c = Catalog::default();
    let body = format!("{}\n{}", key(1), key(2));
    let put = |body: &str| json!({"name":"A","body":body});
    c.change("import", &put(&body), 1).unwrap();
    let report = c.build().unwrap().0;
    let first = &report["nodes"][0]["id"];
    let last = &report["nodes"][1]["id"];
    c.change("transport", &json!({"id":last,"options":{"via":first}}), 2)
        .unwrap();
    let saved = serde_json::to_value(&c).unwrap();
    assert!(saved.get("sources").is_none());
    let mut c: Catalog = serde_json::from_value(saved).unwrap();
    c.change("import", &put(&key(1)), 3).unwrap();
    assert_eq!(c.build().unwrap().0["missingTransport"], json!([last]));
    let reset = json!({"id":last,"options":{},"missing":true});
    c.change("import", &put(&body), 4).unwrap();
    assert_eq!(c.change("transport", &reset, 5), Err("state changed"));
    assert_eq!(c.build().unwrap().0["nodes"][1]["options"]["via"], *first);
    c.change("toggle", &json!({"id":last,"enabled":false}), 6)
        .unwrap();
    c.change("toggle", &json!({"id":first,"enabled":false}), 7)
        .unwrap();
    c.change("transport", &json!({"id":last,"options":{}}), 8)
        .unwrap();
    c.change("toggle", &json!({"id":last,"enabled":true}), 9)
        .unwrap();
    assert_eq!(c.build().unwrap().1.len(), 1);
    let saved = serde_json::to_value(&c).unwrap();
    assert!(saved["sources"].is_object() && saved.get("transport").is_none());
}

#[test]
fn rotation_compares_updated_hop_before_merging_with_another_feed() {
    let mut c = Catalog::default();
    let old = "trojan://old@one.example:443#A\ntrojan://old@two.example:443#B";
    let new = old.replace("old", "new");
    c.change("import", &json!({"name":"A","body":old}), 1)
        .unwrap();
    c.change("import", &json!({"name":"B","body":new}), 2)
        .unwrap();
    let rows = &c.build().unwrap().0["nodes"];
    for i in [0, 2] {
        c.change(
            "transport",
            &json!({"id":rows[i+1]["id"],"options":{"via":rows[i]["id"]}}),
            3,
        )
        .unwrap();
    }
    c.change("import", &json!({"name":"A","body":new}), 4)
        .unwrap();
    let (report, nodes) = c.build().unwrap();
    assert_eq!(nodes.len(), 3);
    assert_eq!(report["nodes"][1]["options"]["via"], rows[2]["id"]);
}
