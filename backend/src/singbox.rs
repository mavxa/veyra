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
    if !routes.groups.is_empty()
        || routes.group_fail_open
        || !routes.lists.is_empty()
        || !routes.proxy.is_empty()
        || !routes.networks.is_empty()
        || !routes.bypass_devices.is_empty()
        || !routes.proxy_devices.is_empty()
    {
        return Err("unsupported sing-box LAN routing policy");
    }
    let mut rules = Vec::new();
    for (domains, mut rule) in [
        (&routes.block, json!({"action":"reject"})),
        (
            &routes.direct,
            json!({"action":"route","outbound":"direct"}),
        ),
    ] {
        if domains.is_empty() {
            continue;
        }
        if domains.iter().any(|d| d.starts_with("geosite:")) {
            return Err("unsupported sing-box geosite");
        }
        rule["domain_suffix"] = json!(
            domains
                .iter()
                .map(|d| d.trim_start_matches('.'))
                .collect::<Vec<_>>()
        );
        rules.push(rule);
    }
    if nodes.is_empty() {
        return Err("no eligible servers");
    }
    let mut outbounds = nodes.iter().map(outbound).collect::<Result<Vec<_>>>()?;
    let target = if nodes.len() == 1 {
        outbounds[0]["tag"].clone()
    } else {
        let tags: Vec<_> = outbounds.iter().map(|out| out["tag"].clone()).collect();
        outbounds.push(json!({"type":"urltest","tag":"auto","outbounds":tags,
            "url":engine::PROBE_URL,"interval":engine::probe_interval()}));
        json!("auto")
    };
    if !routes.direct.is_empty() {
        outbounds.push(json!({"type":"direct","tag":"direct"}));
    }
    Ok(json!({"log":{"disabled":true},
        "inbounds":[{"type":"mixed","listen":"127.0.0.1","listen_port":11808}],
        "route":{"rules":rules,"final":target},"outbounds":outbounds}))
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
    let config = config(nodes, routes)?;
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
