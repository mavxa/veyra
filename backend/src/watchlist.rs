//! Read-only LAN rules for trusted local tools. Never serialize outbound settings.
use super::{Result, V, json};

pub fn query(cfg: &V, action: &str, req: &V) -> Result<V> {
    if action == "match" {
        return veyra::inspect::inspect(cfg, req);
    }
    let rules = cfg["routing"]["rules"].as_array().ok_or("rules")?;
    let mut rows = Vec::new();
    for (index, rule) in rules.iter().enumerate() {
        if !rule["inboundTag"].is_null() {
            continue;
        }
        let tag = rule["outboundTag"]
            .as_str()
            .or(rule["balancerTag"].as_str())
            .ok_or("route")?;
        let mut row = json!({"rule":index+1,"tag":tag});
        for key in ["source", "domain", "ip", "network", "ruleTag"] {
            if !rule[key].is_null() {
                row[key] = rule[key].clone();
            }
        }
        rows.push(row);
    }
    Ok(json!({"rules":rows}))
}

#[test]
fn ordered_private_projection() {
    let cfg = json!({"outbounds":[{"settings":{"password":"secret"}}],"routing":{"rules":[
        {"inboundTag":["local"],"outboundTag":"secret"},
        {"domain":["full:app.example"],"outboundTag":"block","ignored":"secret"},
        {"domain":["domain:example"],"balancerTag":"group-1"},
        {"network":"tcp,udp","outboundTag":"direct"}
    ]}});
    let rows = query(&cfg, "dump", &V::Null).unwrap();
    assert_eq!(rows["rules"].as_array().unwrap().len(), 3);
    assert!(!rows.to_string().contains("secret"));
    assert_eq!(rows["rules"][0]["rule"], 2);
    assert_eq!(rows["rules"][1]["tag"], "group-1");
}
