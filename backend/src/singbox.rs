use crate::{
    Result, V,
    engine::{self, Routes},
    json,
};
use std::fs::File;
use std::io::Seek;
use std::os::fd::FromRawFd;
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};

// Only consume outbounds built by Veyra. Provider JSON never reaches the core.
fn config(nodes: &[V], routes: &Routes) -> Result<V> {
    routes.validate()?;
    if routes.group_fail_open
        || routes
            .groups
            .iter()
            .any(|g| g.reserve.is_some() || g.resolver.is_some() || g.strategy != "leastPing")
    {
        return Err("unsupported sing-box group routing");
    }
    let mut outbounds = nodes.iter().map(outbound).collect::<Result<Vec<_>>>()?;
    // The inspector and both cores must use the same precedence and membership.
    let tags = nodes.iter().map(|n| json!({"tag":n["tag"]})).collect();
    let mut plan = engine::config(tags, routes)?;
    for out in plan["outbounds"].as_array().ok_or("outbounds")? {
        if let Some(iface) = out["streamSettings"]["sockopt"]["interface"].as_str() {
            outbounds.push(json!({"type":"direct","tag":out["tag"],"bind_interface":iface}));
        }
    }
    let mut inbounds =
        vec![json!({"type":"mixed","tag":"local","listen":"127.0.0.1","listen_port":11808})];
    if let Ok(ip) = std::env::var("VEYRA_TPROXY_BIND") {
        engine::tproxy(&mut plan, ip.parse().map_err(|_| "invalid LAN address")?)?;
    }
    if let Ok(ip) = std::env::var("VEYRA_TPROXY6") {
        engine::tproxy6(&mut plan, ip.parse().map_err(|_| "invalid LAN IPv6")?)?;
    }
    for listener in plan["inbounds"]
        .as_array()
        .ok_or("listeners")?
        .iter()
        .skip(1)
    {
        inbounds.push(json!({"type":"tproxy","tag":listener["tag"],"listen":listener["listen"],"listen_port":listener["port"]}));
    }
    let mut rules = Vec::new();
    if inbounds.len() > 1 {
        rules.push(json!({"action":"sniff","inbound":inbounds[1..].iter().map(|i| &i["tag"]).collect::<Vec<_>>()}));
    }
    for rule in plan["routing"]["rules"].as_array().ok_or("routing")? {
        let target = rule.get("balancerTag").unwrap_or(&rule["outboundTag"]);
        let mut next = if target == "block" {
            json!({"action":"reject"})
        } else {
            json!({"action":"route","outbound":target})
        };
        if let Some(domains) = rule["domain"].as_array() {
            let suffixes = domains
                .iter()
                .map(|d| {
                    d.as_str()
                        .and_then(|d| d.strip_prefix("domain:"))
                        .ok_or("unsupported sing-box geosite")
                })
                .collect::<Result<Vec<_>>>()?;
            next["domain_suffix"] = json!(suffixes);
        } else if let Some(ips) = rule["ip"].as_array() {
            if ips
                .iter()
                .any(|ip| ip.as_str().is_some_and(|s| s.starts_with("geoip:")))
            {
                return Err("unsupported sing-box geoip");
            }
            next["ip_cidr"] = json!(ips);
        } else if rule["source"].is_array() {
            next["source_ip_cidr"] = rule["source"].clone();
        } else if rule["inboundTag"] == json!(["local"]) {
            next["inbound"] = rule["inboundTag"].clone();
        } else if rule["network"] == "tcp,udp" && target == "direct" {
            continue;
        } else {
            return Err("unsupported sing-box routing rule");
        }
        rules.push(next);
    }
    for pool in plan["routing"]["balancers"]
        .as_array()
        .into_iter()
        .flatten()
    {
        let tags = if pool["tag"] == "auto" {
            json!(nodes.iter().map(|n| &n["tag"]).collect::<Vec<_>>())
        } else {
            pool["selector"].clone()
        };
        outbounds.push(json!({"type":"urltest","tag":pool["tag"],"outbounds":tags,
            "url":engine::PROBE_URL,"interval":engine::probe_interval()}));
    }
    outbounds.push(json!({"type":"direct","tag":"direct"}));
    Ok(json!({"log":{"disabled":true},"inbounds":inbounds,
        "route":{"rules":rules,"final":"direct"},"outbounds":outbounds}))
}

pub(crate) fn outbound(node: &V) -> Result<V> {
    let stream = &node["streamSettings"];
    if !node["mux"].is_null() {
        return Err("unsupported sing-box mux");
    }
    if !stream["finalmask"].is_null() {
        return Err("unsupported sing-box fragmentation, noise or obfuscation");
    }
    if !stream["sockopt"].is_null()
        || node["tag"]
            .as_str()
            .is_some_and(|tag| tag.starts_with("hop-"))
    {
        return Err("unsupported sing-box hop");
    }
    let s = &node["settings"];
    let mut out = json!({"tag":node["tag"],"type":node["protocol"],"server":s["address"],"server_port":s["port"]});
    match node["protocol"].as_str() {
        Some("http" | "socks") => {
            if !s["user"].is_null() {
                out["username"] = s["user"].clone();
                out["password"] = s["pass"].clone();
            }
        }
        Some("shadowsocks") => {
            out["method"] = match s["method"].as_str() {
                Some("chacha20-poly1305") => json!("chacha20-ietf-poly1305"),
                _ => s["method"].clone(),
            };
            out["password"] = s["password"].clone();
        }
        Some("hysteria") => {
            out["type"] = json!("hysteria2");
            out["password"] = stream["hysteriaSettings"]["auth"].clone();
        }
        Some("trojan") => out["password"] = s["password"].clone(),
        Some("vless") => {
            out["uuid"] = s["id"].clone();
            out["flow"] = s["flow"].clone();
        }
        Some("vmess") => {
            out["uuid"] = s["id"].clone();
            out["security"] = s["security"].clone();
        }
        _ => return Err("unsupported sing-box protocol"),
    }
    if !stream.is_null() {
        match stream["network"].as_str() {
            Some("tcp" | "hysteria") => {}
            Some("ws") => {
                let ws = &stream["wsSettings"];
                out["transport"] = json!({"type":"ws","path":ws["path"]});
                if ws["host"] != "" {
                    out["transport"]["headers"] = json!({"Host":ws["host"]});
                }
            }
            Some("httpupgrade") => {
                let http = &stream["httpupgradeSettings"];
                out["transport"] =
                    json!({"type":"httpupgrade","path":http["path"],"host":http["host"]});
            }
            Some("grpc") => {
                let grpc = &stream["grpcSettings"];
                if grpc["multiMode"] == true || grpc["authority"] != "" {
                    return Err("unsupported sing-box gRPC options");
                }
                out["transport"] = json!({"type":"grpc","service_name":grpc["serviceName"]});
            }
            Some("xhttp") => return Err("unsupported sing-box XHTTP transport"),
            _ => return Err("unsupported sing-box transport"),
        }
        let t = match stream["security"].as_str() {
            Some("tls") => &stream["tlsSettings"],
            Some("reality") => &stream["realitySettings"],
            Some("" | "none") if out["type"] == "vmess" => &V::Null,
            _ => return Err("unsupported sing-box security"),
        };
        if !t.is_null() {
            let mut tls = json!({"enabled":true,"server_name":t["serverName"]});
            if t["alpn"].is_array() {
                tls["alpn"] = t["alpn"].clone();
            }
            if t["fingerprint"] != "" {
                tls["utls"] = json!({"enabled":true,"fingerprint":t["fingerprint"]});
            }
            if stream["security"] == "reality" {
                if t["spiderX"] != "" {
                    return Err("unsupported sing-box REALITY spiderX");
                }
                tls["reality"] =
                    json!({"enabled":true,"public_key":t["publicKey"],"short_id":t["shortId"]});
            }
            out["tls"] = tls;
        }
    }
    Ok(out)
}

pub fn launch(run: bool, nodes: &[V], routes: &Routes, report: &V) -> Result<V> {
    if nodes.len() > 1 && report["favoriteMode"] == "prefer" {
        return Err("sing-box URLTest requires favorite mode all or only");
    }
    let mut active = routes.clone();
    if !report["selected"].is_null() {
        active.groups.clear();
    }
    let config = config(nodes, &active)?;
    // A feed can exceed pipe capacity. Keep credentials anonymous across exec.
    let fd = unsafe { libc::memfd_create(c"veyra".as_ptr(), libc::MFD_CLOEXEC) };
    if fd < 0 {
        return Err("sing-box memfd unavailable");
    }
    let mut input = unsafe { File::from_raw_fd(fd) };
    serde_json::to_writer(&input, &config).map_err(|_| "config")?;
    let mut command = |action: &str| -> Result<Command> {
        input.rewind().map_err(|_| "config")?;
        let reader = input.try_clone().map_err(|_| "config")?;
        let mut cmd = Command::new("sing-box");
        cmd.args([action, "-c", "stdin"])
            .stdin(reader)
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        Ok(cmd)
    };
    if !command("check")?
        .status()
        .map_err(|_| "sing-box unavailable")?
        .success()
    {
        return Err("sing-box rejected candidate");
    }
    if run {
        let _ = command("run")?.exec();
        return Err("sing-box unavailable");
    }
    Ok(json!({"ok":true,"engine":"sing-box"}))
}

#[test]
fn reality_keeps_tls_and_rejects_unsupported_options() {
    let url = url::Url::parse("vless://00000000-0000-4000-8000-000000000001@example.org:443?security=reality&sni=example.org&pbk=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAE&sid=1234").unwrap();
    let mut nodes = [crate::engine::outbound(&url, "node-test").unwrap()];
    let routes = Routes::default();
    let cfg = config(&nodes, &routes).unwrap();
    let tls = &cfg["outbounds"][0]["tls"];
    assert_eq!(tls["enabled"], true);
    assert_eq!(tls["utls"]["fingerprint"], "chrome");
    assert_eq!(tls["reality"]["short_id"], "1234");
    nodes[0]["streamSettings"]["realitySettings"]["spiderX"] = json!("/path");
    assert!(config(&nodes, &routes).is_err());
}

#[test]
fn group_pool_excludes_unassigned_nodes() {
    let ids = ["1".repeat(24), "2".repeat(24), "3".repeat(24)];
    let nodes = ids
        .iter()
        .map(|id| {
            json!({"tag":format!("node-{id}"),"protocol":"http",
        "settings":{"address":"127.0.0.1","port":8080}})
        })
        .collect::<Vec<_>>();
    let mut routes: Routes = serde_json::from_value(json!({
        "lists":[{"name":"video","proxy":["video.example"],"networks":[]}],
        "groups":[{"name":"media","lists":["video"],"members":&ids[..2],"strategy":"leastPing"}]
    }))
    .unwrap();
    let cfg = config(&nodes, &routes).unwrap();
    let pools = cfg["outbounds"].as_array().unwrap();
    let group = pools.iter().find(|p| p["tag"] == "group-0").unwrap();
    assert_eq!(
        group["outbounds"],
        json!([nodes[0]["tag"], nodes[1]["tag"]])
    );
    assert!(
        cfg["route"]["rules"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["outbound"] == "group-0" && r["domain_suffix"] == json!(["video.example"]))
    );
    routes.groups[0].strategy = "random".into();
    assert!(config(&nodes, &routes).is_err());
}

#[test]
fn interface_lists_share_one_bound_outbound() {
    let nodes = [
        json!({"tag":"node-test","protocol":"http","settings":{"address":"127.0.0.1","port":8080}}),
    ];
    let routes: Routes = serde_json::from_value(json!({"lists":[
        {"name":"video","interface":"wan2","proxy":["video.example"],"networks":[]},
        {"name":"work","interface":"wan2","proxy":[],"networks":["192.0.2.0/24"]}
    ]}))
    .unwrap();
    let cfg = config(&nodes, &routes).unwrap();
    let bound: Vec<_> = cfg["outbounds"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|o| o["tag"] == "iface-wan2")
        .collect();
    assert_eq!(bound.len(), 1);
    assert_eq!(bound[0]["bind_interface"], "wan2");
    assert_eq!(
        cfg["route"]["rules"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|r| r["outbound"] == "iface-wan2")
            .count(),
        2
    );
}
