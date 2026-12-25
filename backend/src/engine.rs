use crate::{Result, V, json};
use percent_encoding::percent_decode_str;
use std::collections::BTreeMap;
use url::Url;

// Build only the outbound we own. Never execute provider-supplied routing or inbounds.
pub fn outbound(u: &Url, tag: &str) -> Result<V> {
    let params: BTreeMap<_, _> = u.query_pairs().collect();
    let get = |key: &str| params.get(key).map(|s| s.as_ref()).unwrap_or("");
    let host = u.host_str().ok_or("host")?.trim_matches(['[', ']']);
    let port = u.port().ok_or("port")?;
    let protocol = u.scheme();
    let settings = match protocol {
        "vless" => {
            json!({"address":host,"port":port,"id":u.username(),"encryption":"none","flow":get("flow")})
        }
        "trojan" => {
            json!({"address":host,"port":port,"password":percent_decode_str(u.username()).decode_utf8().map_err(|_|"password")?})
        }
        _ => return Err("protocol"),
    };
    let net = match get("type") {
        "" | "raw" => "tcp",
        "splithttp" => "xhttp",
        s => s,
    };
    let security = match get("security") {
        "" if protocol == "trojan" => "tls",
        s => s,
    };
    let mut stream = json!({"network":net,"security":security});
    let sni = if get("sni").is_empty() {
        host
    } else {
        get("sni")
    };
    match security {
        "tls" => {
            let mut tls = json!({"serverName":sni,"fingerprint":get("fp")});
            if !get("alpn").is_empty() {
                tls["alpn"] = json!(get("alpn").split(',').collect::<Vec<_>>())
            }
            if std::env::var_os("SSL_CERT_FILE").is_some() {
                tls["useSystemCA"] = json!(true);
            }
            stream["tlsSettings"] = tls;
        }
        "reality" => {
            let fp = if get("fp").is_empty() {
                "chrome"
            } else {
                get("fp")
            };
            stream["realitySettings"] = json!({"serverName":sni,"fingerprint":fp,"publicKey":get("pbk"),"shortId":get("sid"),"spiderX":get("spx")});
        }
        _ => return Err("require TLS or REALITY"),
    };
    if !matches!(get("encryption"), "" | "none")
        || !get("extra").is_empty() && get("extra") != "{}"
        || !matches!(get("headerType"), "" | "none")
    {
        return Err("unsupported options");
    }
    match net {
        "tcp" => {}
        "grpc" => {
            stream["grpcSettings"] = json!({"serviceName":get("serviceName"),"authority":get("authority"),"multiMode":get("mode")=="multi"})
        }
        "ws" => stream["wsSettings"] = json!({"path":get("path"),"host":get("host")}),
        "xhttp" => {
            stream["xhttpSettings"] =
                json!({"path":get("path"),"host":get("host"),"mode":get("mode")})
        }
        _ => return Err("transport"),
    }
    Ok(json!({"tag":tag,"protocol":protocol,"settings":settings,"streamSettings":stream}))
}

pub fn config(nodes: Vec<V>) -> Result<V> {
    if nodes.is_empty() {
        return Err("no eligible servers");
    }
    let mut cfg = json!({"log":{"loglevel":"warning"},"inbounds":[{"listen":"127.0.0.1","port":10808,"protocol":"socks","tag":"local","settings":{"udp":true}}],"outbounds":nodes});
    if nodes.len() > 1 {
        cfg["observatory"] = json!({"subjectSelector":["node-"],"probeURL":"https://www.gstatic.com/generate_204","probeInterval":"3m","enableConcurrency":false});
        cfg["routing"] = json!({"balancers":[{"tag":"auto","selector":["node-"],"strategy":{"type":"leastPing"}}],"rules":[{"type":"field","inboundTag":["local"],"balancerTag":"auto"}]});
    }
    Ok(cfg)
}
