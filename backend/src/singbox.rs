use crate::{Result, V, engine::Routes, json};
use std::io::Write;
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};

// Only consume outbounds built by Veyra. Provider JSON never reaches the core.
fn config(nodes: &[V], routes: &V) -> Result<V> {
    if routes != &json!(Routes::default()) {
        return Err("sing-box preview requires an empty routing policy");
    }
    let [node] = nodes else {
        return Err("sing-box preview requires one server without hops");
    };
    let stream = &node["streamSettings"];
    if !node["mux"].is_null()
        || !stream["sockopt"].is_null()
        || !stream["finalmask"].is_null()
        || (!stream.is_null() && stream["network"] != "tcp")
    {
        return Err("unsupported sing-box transport");
    }
    let s = &node["settings"];
    let mut out = json!({"tag":"proxy","type":node["protocol"],"server":s["address"],"server_port":s["port"]});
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
    Ok(json!({"log":{"disabled":true},
        "inbounds":[{"type":"socks","listen":"127.0.0.1","listen_port":11808}],
        "outbounds":[out],"route":{"final":"proxy"}}))
}

pub fn launch(run: bool, nodes: &[V], routes: &V) -> Result<V> {
    let bytes = serde_json::to_vec(&config(nodes, routes)?).map_err(|_| "config")?;
    // Stay within Linux PIPE_BUF when writing before exec. No secrets on disk or argv.
    if bytes.len() > libc::PIPE_BUF {
        return Err("sing-box preview config too large");
    }
    let command = |action: &str| -> Result<Command> {
        let (reader, mut writer) = std::io::pipe().map_err(|_| "pipe")?;
        writer.write_all(&bytes).map_err(|_| "pipe")?;
        drop(writer);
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
    let routes = json!(Routes::default());
    let cfg = config(&nodes, &routes).unwrap();
    let tls = &cfg["outbounds"][0]["tls"];
    assert_eq!(tls["enabled"], true);
    assert_eq!(tls["utls"]["fingerprint"], "chrome");
    assert_eq!(tls["reality"]["short_id"], "1234");
    nodes[0]["streamSettings"]["realitySettings"]["spiderX"] = json!("/path");
    assert!(config(&nodes, &routes).is_err());
}
