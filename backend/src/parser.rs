use base64::prelude::*;
use percent_encoding::percent_decode_str;
use serde_json::{Value as V, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use url::Url;
pub const FEED_LIMIT: u64 = 8 * 1024 * 1024;
type Result<T> = std::result::Result<T, &'static str>;

fn label(raw: &str) -> String {
    let name = percent_decode_str(raw).decode_utf8_lossy();
    if name.contains("://")
        || name.contains('@')
        || name.contains('=')
        || name
            .split(|c: char| !c.is_alphanumeric() && c != '-')
            .any(|w| (w.is_ascii() && w.len() > 24) || uuid::Uuid::parse_str(w).is_ok())
    {
        return String::new();
    }
    name.chars()
        .filter(|c| {
            !c.is_control() && !matches!(*c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
        })
        .take(64)
        .collect()
}
fn region(name: &str) -> String {
    let mut flag = String::new();
    for c in name.chars() {
        if ('🇦'..='🇿').contains(&c) {
            flag.push((b'A' + (c as u32 - '🇦' as u32) as u8) as char);
            if flag.len() == 2 {
                return flag;
            }
        } else {
            flag.clear()
        }
    }
    name.split(|c: char| !c.is_ascii_alphabetic())
        .find(|s| s.len() == 2 && s.chars().all(|c| c.is_ascii_uppercase()))
        .unwrap_or("")
        .into()
}
fn decode64(s: &str) -> Result<String> {
    [
        BASE64_URL_SAFE_NO_PAD,
        BASE64_URL_SAFE,
        BASE64_STANDARD_NO_PAD,
        BASE64_STANDARD,
    ]
    .iter()
    .find_map(|e| e.decode(s).ok())
    .and_then(|b| String::from_utf8(b).ok())
    .ok_or("invalid base64 link")
}

pub fn link(line: &str) -> Result<Url> {
    if let Some(raw) = line.strip_prefix("vmess://") {
        let (body, label) = raw.split_once('#').unwrap_or((raw, ""));
        let v: V = serde_json::from_str(&decode64(body)?).map_err(|_| "invalid VMess")?;
        let get = |key: &str| v[key].as_str().unwrap_or("");
        let mut u = Url::parse("vmess://localhost").unwrap();
        u.set_host(Some(v["add"].as_str().ok_or("address")?))
            .map_err(|_| "address")?;
        u.set_port(Some(
            v["port"]
                .as_u64()
                .and_then(|n| u16::try_from(n).ok())
                .or_else(|| get("port").parse().ok())
                .ok_or("port")?,
        ))
        .map_err(|_| "port")?;
        u.set_username(get("id")).map_err(|_| "id")?;
        let net = get("net");
        let mut q = u.query_pairs_mut();
        for (k, key) in [
            ("type", "net"),
            ("security", "tls"),
            ("sni", "sni"),
            ("fp", "fp"),
            ("alpn", "alpn"),
            ("cipher", "scy"),
            ("host", "host"),
            ("path", "path"),
        ] {
            if !get(key).is_empty() {
                q.append_pair(k, get(key));
            }
        }
        if net == "grpc" {
            q.append_pair("serviceName", get("path"))
                .append_pair("authority", get("host"))
                .append_pair("mode", get("type"));
        } else if net == "tcp" {
            q.append_pair("headerType", get("type"));
        }
        if !v["aid"].is_null() && v["aid"] != 0 && !matches!(v["aid"].as_str(), Some("0" | "")) {
            q.append_pair("aid", "unsupported");
        }
        drop(q);
        u.set_fragment(Some(if label.is_empty() { get("ps") } else { label }));
        return Ok(u);
    }
    if let Some(raw) = line.strip_prefix("ss://") {
        let (body, label) = raw.split_once('#').unwrap_or((raw, ""));
        let (body, query) = body.split_once('?').unwrap_or((body, ""));
        let decoded;
        let (auth, server) = if let Some((auth, server)) = body.rsplit_once('@') {
            let auth = percent_decode_str(auth).decode_utf8().map_err(|_| "auth")?;
            decoded = if auth.contains(':') {
                auth.into_owned()
            } else {
                decode64(&auth)?
            };
            (decoded.as_str(), server)
        } else {
            decoded = decode64(body)?;
            decoded.rsplit_once('@').ok_or("invalid SS")?
        };
        let (method, password) = auth.split_once(':').ok_or("invalid SS")?;
        let mut u = Url::parse(&format!("ss://{server}")).map_err(|_| "address")?;
        if !u.username().is_empty() || u.password().is_some() || password.is_empty() {
            return Err("invalid SS");
        }
        u.set_username(
            &percent_encoding::utf8_percent_encode(password, percent_encoding::NON_ALPHANUMERIC)
                .to_string(),
        )
        .map_err(|_| "password")?;
        u.set_query(Some(query));
        u.query_pairs_mut().append_pair("method", method);
        u.set_fragment(Some(label));
        return Ok(u);
    }
    Url::parse(line).map_err(|_| "invalid link")
}

fn node(mut u: Url, name: &str) -> Result<V> {
    let name = label(name);
    u.set_fragment(None);
    let mut params = BTreeMap::new();
    for (k, v) in u.query_pairs() {
        if params.insert(k.to_string(), v.to_string()).is_some() {
            return Err("duplicate parameter");
        }
    }
    u.set_query(None);
    let mut transport = params
        .get("type")
        .map(String::as_str)
        .unwrap_or("tcp")
        .to_lowercase();
    let hy2 = matches!(u.scheme(), "hy2" | "hysteria2");
    if hy2 {
        transport = "quic".into();
        u.set_scheme("hysteria2").map_err(|_| "scheme")?;
    }
    if transport == "raw" {
        transport = "tcp".into()
    }
    if transport == "splithttp" {
        transport = "xhttp".into()
    }
    params.insert("type".into(), transport.clone());
    if params.get("encryption").is_some_and(|s| s == "none") {
        params.remove("encryption");
    }
    params.retain(|_, v| !v.is_empty());
    let external = matches!(u.scheme(), "socks5" | "http");
    let reason = if !matches!(
        u.scheme(),
        "ss" | "vmess" | "vless" | "trojan" | "hysteria2" | "socks5" | "http"
    ) {
        Some("protocol")
    } else if u.host_str().is_none()
        || u.port_or_known_default().unwrap_or(0) == 0
        || (!external && u.username().is_empty())
        || (matches!(u.scheme(), "vmess" | "vless") && uuid::Uuid::parse_str(u.username()).is_err())
        || (!external && u.password().is_some())
    {
        Some("invalid")
    } else if !hy2
        && !matches!(
            transport.as_str(),
            "tcp" | "ws" | "grpc" | "xhttp" | "httpupgrade"
        )
    {
        Some("transport")
    } else if params
        .get("security")
        .is_some_and(|s| !matches!(s.as_str(), "tls" | "none" | "reality"))
    {
        Some("security")
    } else if params.get("security").is_some_and(|s| s == "reality")
        && ["pbk", "sni"]
            .iter()
            .any(|k| params.get(*k).is_none_or(String::is_empty))
    {
        Some("reality")
    } else if transport == "xhttp" {
        if params
            .get("extra")
            .is_some_and(|s| !serde_json::from_str::<V>(s).is_ok_and(|v| v.is_object()))
        {
            Some("extra")
        } else {
            Some("unverified")
        }
    } else {
        None
    };
    u.query_pairs_mut().extend_pairs(params.iter());
    let id = Sha256::digest(u.as_str())
        .iter()
        .take(12)
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    Ok(
        json!({"id":&id[..24],"name":if name.is_empty(){format!("Node {}",&id[..6])}else{name.clone()},"region":region(&name),"protocol":match u.scheme(){"http"=>"HTTP","socks5"=>"SOCKS5","ss"=>"Shadowsocks","vmess"=>"VMess","vless"=>"VLESS","trojan"=>"Trojan","hysteria2"=>"Hysteria2",_=>"?"},"transport":if hy2||matches!(transport.as_str(),"tcp"|"ws"|"grpc"|"xhttp"|"httpupgrade"){transport.as_str()}else{"?"},"reason":reason,"enabled":reason.is_none()}),
    )
}
fn xray(item: &V) -> Result<(V, Url)> {
    let supported = |o: &&V| o["protocol"] == "vless" || o["protocol"] == "trojan";
    let multiple = item["outbounds"]
        .as_array()
        .is_some_and(|a| a.iter().filter(supported).count() > 1);
    let out = item["outbounds"]
        .as_array()
        .and_then(|a| a.iter().find(supported))
        .unwrap_or(item);
    let trojan = out["protocol"] == "trojan";
    if out["protocol"] != "vless" && !trojan {
        return Err("no supported outbound");
    }
    let servers = &out["settings"][if trojan { "servers" } else { "vnext" }];
    let server = if servers.is_null() {
        &out["settings"]
    } else {
        &servers[0]
    };
    if trojan && server["password"].as_str().is_none_or(str::is_empty) {
        return Err("no supported outbound");
    }
    let user = if servers.is_null() {
        server
    } else {
        &server["users"][0]
    };
    let stream = &out["streamSettings"];
    let net = match stream["network"].as_str() {
        None | Some("raw") => "tcp",
        Some(v) => v,
    };
    let security = stream["security"].as_str().unwrap_or("none");
    let tls = &stream[format!("{security}Settings")];
    let opts = if net == "splithttp" && stream["splithttpSettings"].is_null() {
        &stream["xhttpSettings"]
    } else {
        &stream[format!("{net}Settings")]
    };
    let mut u = Url::parse(if trojan {
        "trojan://localhost"
    } else {
        "vless://localhost"
    })
    .unwrap();
    u.set_host(Some(server["address"].as_str().ok_or("address")?))
        .map_err(|_| "address")?;
    u.set_port(Some(
        server["port"]
            .as_u64()
            .and_then(|n| u16::try_from(n).ok())
            .ok_or("port")?,
    ))
    .map_err(|_| "port")?;
    if trojan && (security != "tls" || tls["allowInsecure"] == true) {
        return Err("no supported outbound");
    }
    let password;
    let username = if trojan {
        password = percent_encoding::utf8_percent_encode(
            server["password"].as_str().ok_or("password")?,
            percent_encoding::NON_ALPHANUMERIC,
        )
        .to_string();
        &password
    } else {
        user["id"].as_str().ok_or("id")?
    };
    u.set_username(username).map_err(|_| "id")?;
    {
        let mut q = u.query_pairs_mut();
        q.append_pair("type", net).append_pair("security", security);
        for (key, value) in [
            ("sni", &tls["serverName"]),
            ("fp", &tls["fingerprint"]),
            ("pbk", &tls["publicKey"]),
            ("sid", &tls["shortId"]),
            ("flow", &user["flow"]),
            ("path", &opts["path"]),
            ("host", &opts["host"]),
            ("mode", &opts["mode"]),
            ("serviceName", &opts["serviceName"]),
            ("authority", &opts["authority"]),
            ("spx", &tls["spiderX"]),
        ] {
            if let Some(v) = value.as_str() {
                q.append_pair(key, v);
            }
        }
        if opts["host"].is_null()
            && let Some(host) = opts["headers"]["Host"].as_str()
        {
            q.append_pair("host", host);
        }
        if matches!(net, "xhttp" | "splithttp")
            && opts["extra"].is_null()
            && let Some(fields) = opts.as_object()
        {
            let mut extra = fields.clone();
            for key in ["path", "host", "mode"] {
                extra.remove(key);
            }
            if !extra.is_empty() {
                q.append_pair("extra", &V::Object(extra).to_string());
            }
        } else if !opts["extra"].is_null() {
            q.append_pair("extra", &opts["extra"].to_string());
        }
        if let Some(alpn) = tls["alpn"].as_array() {
            q.append_pair(
                "alpn",
                &alpn
                    .iter()
                    .filter_map(V::as_str)
                    .collect::<Vec<_>>()
                    .join(","),
            );
        }
    }
    let mut row = node(
        u.clone(),
        item["remarks"]
            .as_str()
            .or(out["tag"].as_str())
            .unwrap_or(""),
    )?;
    if multiple
        || !out["proxySettings"]["tag"].is_null()
        || !stream["sockopt"]["dialerProxy"].is_null()
        || server["users"].as_array().is_some_and(|a| a.len() > 1)
        || servers.as_array().is_some_and(|a| a.len() > 1)
    {
        row["reason"] = json!("chain");
        row["enabled"] = json!(false);
        // Keep a chained profile distinct from an equivalent standalone first hop.
        let digest = Sha256::digest(if item["outbounds"].is_null() {
            out.to_string()
        } else {
            item["outbounds"].to_string()
        });
        row["id"] = json!(
            digest
                .iter()
                .take(12)
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        );
    }
    Ok((row, u))
}
#[cfg(test)]
fn parse(input: &str) -> Result<Vec<V>> {
    Ok(profiles(input)?.into_iter().map(|(row, _)| row).collect())
}
pub fn profiles(input: &str) -> Result<Vec<(V, Url)>> {
    let s = input.trim().trim_start_matches('\u{feff}').trim();
    if s.is_empty() || s.len() > FEED_LIMIT as usize {
        return Err("empty or oversized");
    }
    let decoded;
    let s = if s.starts_with(['[', '{']) || s.contains("://") {
        s
    } else {
        let data = s.split_whitespace().collect::<String>();
        decoded = String::from_utf8(
            [
                BASE64_STANDARD,
                BASE64_STANDARD_NO_PAD,
                BASE64_URL_SAFE,
                BASE64_URL_SAFE_NO_PAD,
            ]
            .iter()
            .find_map(|e| e.decode(&data).ok())
            .ok_or("base64")?,
        )
        .map_err(|_| "encoding")?;
        decoded.trim()
    };
    let mut rows = Vec::new();
    if s.starts_with(['[', '{']) {
        let value: V = serde_json::from_str(s).map_err(|_| "json")?;
        for item in value
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(std::slice::from_ref(&value))
        {
            if rows.len() >= 2000 {
                return Err("too many nodes");
            }
            match xray(item) {
                Ok(row) => rows.push(row),
                Err("no supported outbound")
                    if value.is_array() && item["outbounds"].is_array() =>
                {
                    continue;
                }
                Err(e) => return Err(e),
            }
        }
    } else {
        for line in s
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && !l.starts_with('#'))
        {
            if line.len() > 16384 || rows.len() >= 2000 {
                return Err("limit");
            }
            let u = link(line)?;
            let name = u.fragment().unwrap_or("").to_string();
            rows.push((node(u.clone(), &name)?, u));
        }
    }
    let mut ids = HashSet::new();
    rows.retain(|(v, _)| ids.insert(v["id"].clone()));
    if rows.is_empty() {
        Err("no nodes")
    } else {
        Ok(rows)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    const LINK: &str = "vless://00000000-0000-4000-8000-000000000001@de.example:443?security=reality&pbk=example&sni=a.example&type=tcp#DE";
    #[test]
    fn feed_size_boundary() {
        let mut feed = format!("{LINK}\n#");
        feed.push_str(&"x".repeat(3 * 1024 * 1024));
        assert_eq!(parse(&feed).unwrap().len(), 1);
        assert!(parse(&"x".repeat(FEED_LIMIT as usize + 1)).is_err());
    }
    #[test]
    fn mixed_protocol_feed() {
        let other = json!({"outbounds":[{"protocol":"trojan"}]});
        let vless = json!({"outbounds":[{"protocol":"vless","settings":{"vnext":[{"address":"example.org","port":443,"users":[{"id":"00000000-0000-4000-8000-000000000001"}]}]}}]});
        assert_eq!(parse(&json!([other, vless]).to_string()).unwrap().len(), 1);
        assert!(parse(&json!([other]).to_string()).is_err());
    }
    #[test]
    fn extra_protocols() {
        let t = json!({"protocol":"trojan","settings":{"servers":[{"address":"example.org","port":443,"password":"p@ss#word"}]},"streamSettings":{"network":"raw","security":"tls","tlsSettings":{"serverName":"example.org"}}});
        let rows = profiles(&t.to_string()).unwrap();
        assert_eq!(rows[0].0["protocol"], "Trojan");
        assert_eq!(rows[0].1.username(), "p%40ss%23word");
        assert!(!rows[0].0.to_string().contains("word"));
        let hy =
            parse("hy2://demo@example.org:443#one\nhysteria2://demo@example.org:443#two").unwrap();
        assert_eq!(hy.len(), 1);
        assert_eq!(hy[0]["transport"], "quic");
    }
    #[test]
    fn identity() {
        assert_eq!(label("🇷🇺 Санкт-Петербург"), "🇷🇺 Санкт-Петербург");
        let id = |s: &str| parse(s).unwrap()[0]["id"].clone();
        assert_eq!(
            id(LINK),
            id(&LINK.replace("#DE", "&encryption=none&sid=#x"))
        );
        assert_eq!(id(LINK), id(&LINK.replace("#DE", "#New")));
        for (a, b) in [
            ("443", "8443"),
            ("tcp", "grpc"),
            ("example&sni", "rotated&sni"),
            ("a.example", "b.example"),
            ("#", "&path=/a#"),
        ] {
            assert_ne!(id(LINK), id(&LINK.replace(a, b)))
        }
        let data = parse(&BASE64_STANDARD.encode(LINK)).unwrap();
        assert_eq!(data, parse(LINK).unwrap());
        assert!(!json!(data).to_string().contains("example"));
    }
    #[test]
    fn chain_is_not_a_single_server() {
        let mut v: V = serde_json::from_str(include_str!("../../tests/xray.json")).unwrap();
        let first = v["outbounds"][0].clone();
        v["outbounds"].as_array_mut().unwrap().push(first);
        let (row, _) = xray(&v).unwrap();
        assert_eq!(row["reason"], "chain");
        assert_eq!(row["enabled"], false);
    }
    #[test]
    fn formats() {
        let s = LINK
            .replace("tcp", "splithttp")
            .replace("#", "&extra=%7B%7D#");
        assert_eq!(parse(&s).unwrap()[0]["reason"], "unverified");
        assert_eq!(
            parse(&s.replace("%7B%7D", "%257B%257D")).unwrap()[0]["reason"],
            "extra"
        );
        for s in ["", "[]", "bad data", "{}"] {
            assert!(parse(s).is_err())
        }
        let j = include_str!("../../tests/xray.json");
        assert_eq!(parse(j).unwrap()[0]["transport"], "grpc");
    }
}
