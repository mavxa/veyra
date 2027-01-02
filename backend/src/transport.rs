//! Only locally configured, bounded transport settings are applied.
//! Provider-supplied chains and arbitrary Xray JSON remain unsupported.
use crate::{Result, V, json};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Options {
    pub via: Option<String>,
    pub fingerprint: Option<String>,
    pub mux: u8,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub fragment: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub noise: bool,
}

pub(crate) type Overrides = BTreeMap<String, Options>;

pub(crate) fn capabilities(out: &V) -> V {
    let stream = &out["streamSettings"];
    let tcp = matches!(
        stream["network"].as_str(),
        None | Some("tcp" | "ws" | "httpupgrade")
    );
    let tls = matches!(stream["security"].as_str(), Some("tls" | "reality"));
    let mux = tcp
        && matches!(out["protocol"].as_str(), Some("vmess" | "trojan" | "vless"))
        && out["settings"]["flow"].as_str().is_none_or(str::is_empty);
    let fragment = tcp && stream["security"] == "tls";
    let noise = out["protocol"] == "hysteria" && stream["finalmask"].is_null();
    json!({"via":tcp,"tls":tls && out["protocol"]!="hysteria","mux":mux,"fragment":fragment,"noise":noise})
}

pub(crate) fn apply(out: &mut V, options: &Options) -> Result<()> {
    let caps = capabilities(out);
    if options.mux != 0 {
        if caps["mux"] != true || !matches!(options.mux, 2 | 4 | 8 | 16) {
            return Err("invalid mux");
        }
        out["mux"] = json!({"enabled":true,"concurrency":options.mux});
    }
    if let Some(fp) = &options.fingerprint {
        if caps["tls"] != true
            || !matches!(
                fp.as_str(),
                "chrome" | "firefox" | "safari" | "ios" | "android" | "edge" | "random"
            )
        {
            return Err("invalid fingerprint");
        }
        let stream = &mut out["streamSettings"];
        let key = if stream["security"] == "reality" {
            "realitySettings"
        } else {
            "tlsSettings"
        };
        stream[key]["fingerprint"] = json!(fp);
    }
    if options.fragment {
        if caps["fragment"] != true || options.via.is_some() {
            return Err("invalid fragment");
        }
        out["streamSettings"]["finalmask"] = json!({"tcp":[{
            "type":"fragment","settings":{"packets":"tlshello","length":"100-200","delay":1,"maxSplit":8}
        }]});
    }
    if options.noise {
        if caps["noise"] != true {
            return Err("invalid noise");
        }
        out["streamSettings"]["finalmask"] = json!({"udp":[{
            "type":"noise","settings":{"noise":[{"rand":"32-64","delay":0}]}
        }]});
    }
    if let Some(via) = &options.via {
        if caps["via"] != true {
            return Err("invalid hop");
        }
        out["streamSettings"]["sockopt"]["dialerProxy"] = json!(format!("hop-{via}"));
    }
    Ok(())
}

pub(crate) fn assemble(
    mut available: BTreeMap<String, V>,
    wanted: &BTreeSet<String>,
    overrides: &Overrides,
) -> Result<Vec<V>> {
    let mut helpers = BTreeSet::new();
    for (id, opt) in overrides {
        if let Some(via) = &opt.via {
            if id == via || overrides.get(via).is_some_and(|o| o.via.is_some()) {
                return Err("invalid hop");
            }
            if available.contains_key(id) && !available.contains_key(via) {
                return Err("missing hop");
            }
            if wanted.contains(id) {
                helpers.insert(via.clone());
            }
        }
        if let Some(out) = available.get_mut(id) {
            apply(out, opt)?;
        }
    }
    let mut hops = Vec::new();
    for id in helpers {
        let mut hop = available.get(&id).ok_or("missing hop")?.clone();
        hop["tag"] = json!(format!("hop-{id}"));
        hops.push(hop);
    }
    let mut nodes: Vec<_> = available
        .into_iter()
        .filter(|(id, _)| wanted.contains(id))
        .map(|(_, v)| v)
        .collect();
    nodes.extend(hops);
    Ok(nodes)
}
