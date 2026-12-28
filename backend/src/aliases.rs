use super::{Command, Result, V, detect, json};
use std::collections::BTreeMap;

// BusyBox nslookup prints CNAME records from the same A response.
// Never chase aliases with further queries or infer policy from a shared IP.
fn chain(host: &str, answer: &str) -> Result<Vec<String>> {
    let mut links = BTreeMap::new();
    for line in answer.lines() {
        let Some((from, to)) = line.split_once("canonical name =") else {
            continue;
        };
        let norm = |s: &str| s.trim().trim_end_matches('.').to_ascii_lowercase();
        let (from, to) = (norm(from), norm(to));
        if let Some(old) = links.insert(from, to.clone())
            && old != to
        {
            return Err("ambiguous CNAME");
        }
    }
    let mut path = vec![host.to_owned()];
    while let Some(next) = links.get(path.last().unwrap()) {
        if path.len() > 8 || !detect::valid(next) || path.contains(next) {
            return Err("invalid CNAME chain");
        }
        path.push(next.clone());
    }
    Ok(path)
}

pub fn inspect(input: &V, saved: &V, active: Option<&V>) -> Result<V> {
    let host = input["target"]
        .as_str()
        .ok_or("host")?
        .trim()
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if !detect::valid(&host) {
        return Err("host");
    }
    let response = Command::new("nslookup")
        .args(["-type=A", "-timeout=3", "-retry=1", &format!("{host}.")])
        .output()
        .map_err(|_| "DNS")?;
    if !response.status.success() {
        return Err("DNS");
    }
    let names = chain(&host, &String::from_utf8_lossy(&response.stdout))?;
    let mut rows = Vec::new();
    for name in names.into_iter().skip(1) {
        let query = json!({"target":name,"device":input["device"]});
        let lookup = |cfg: &V| veyra::inspect::inspect(cfg, &query);
        rows.push(
            json!({"name":name,"saved":lookup(saved)?,"active":active.map(lookup).transpose()?}),
        );
    }
    Ok(json!(rows))
}

#[test]
fn bounded_aliases() {
    let data = "b.org. canonical name = c.org.\nunrelated.org canonical name = other.org\nA.ORG\tcanonical name = B.org";
    assert_eq!(chain("a.org", data).unwrap(), ["a.org", "b.org", "c.org"]);
    assert_eq!(chain("d.org", data).unwrap(), ["d.org"]);
    for end in [
        "c.org canonical name = a.org",
        "b.org canonical name = z.org",
        "c.org canonical name = private.lan",
    ] {
        assert!(chain("a.org", &format!("{data}\n{end}")).is_err());
    }
    let links = (0..9)
        .map(|i| format!("{i}.org canonical name = {}.org", i + 1))
        .collect::<Vec<_>>();
    assert!(chain("0.org", &links.join("\n")).is_err());
    assert_eq!(chain("0.org", &links[..8].join("\n")).unwrap().len(), 9);
}
