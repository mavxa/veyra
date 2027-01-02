use crate::{Result, V, engine, feed, json, parser};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default, Deserialize)]
pub struct Catalog {
    #[serde(default)]
    transport: crate::transport::Overrides,
    #[serde(alias = "sourcesV2")]
    sources: BTreeMap<String, Source>,
    disabled: BTreeSet<String>,
    selected: Option<String>,
    #[serde(default)]
    favorites: Option<BTreeSet<String>>,
    #[serde(default)]
    favorite_mode: String,
    #[serde(default)]
    pub routes: engine::Routes,
    #[serde(default)]
    remote_lists: BTreeMap<String, RemoteList>,
}
// Legacy readers ignore unknown fields. Version the required source map when
// overrides exist, so even an old rollback script cannot drop a required hop.
impl Serialize for Catalog {
    fn serialize<S: serde::Serializer>(
        &self,
        serializer: S,
    ) -> std::result::Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let legacy = self.transport.is_empty();
        let mut state = serializer.serialize_struct("Catalog", if legacy { 7 } else { 8 })?;
        if !legacy {
            state.serialize_field("transport", &self.transport)?;
        }
        state.serialize_field(if legacy { "sources" } else { "sourcesV2" }, &self.sources)?;
        state.serialize_field("disabled", &self.disabled)?;
        state.serialize_field("selected", &self.selected)?;
        state.serialize_field("favorites", &self.favorites)?;
        state.serialize_field("favorite_mode", &self.favorite_mode)?;
        state.serialize_field("routes", &self.routes)?;
        state.serialize_field("remote_lists", &self.remote_lists)?;
        state.end()
    }
}

#[derive(Serialize, Deserialize)]
struct RemoteList {
    url: String,
    hours: u64,
    updated: u64,
}
#[derive(Default, Serialize, Deserialize)]
struct Source {
    body: String,
    url: Option<String>,
    device: Option<String>,
    agent: Option<String>,
    hours: u64,
    updated: u64,
    usage: V,
    exclude: Vec<String>,
    countries: Vec<String>,
}
const MANUAL: &str = "@manual";
fn text<'a>(v: &'a V, k: &str) -> Result<&'a str> {
    v[k].as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or("missing field")
}
fn list(v: &V) -> Result<Vec<String>> {
    let a = v
        .as_array()
        .filter(|a| a.len() <= 64)
        .ok_or("invalid list")?;
    a.iter()
        .map(|x| {
            x.as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= 96)
                .map(String::from)
                .ok_or("invalid filter")
        })
        .collect()
}
type Rotations = BTreeMap<String, String>;

// Compare only profiles from one feed. Never match by position or display name alone.
fn rotations(old: &str, new: &[(V, url::Url)]) -> Result<Rotations> {
    if old.is_empty() {
        return Ok(Rotations::new());
    }
    let old = parser::profiles(old)?;
    let index = |profiles: &[(V, url::Url)]| {
        let mut keys = BTreeMap::new();
        let mut ids = BTreeSet::new();
        for (row, u) in profiles {
            let id = row["id"].as_str().unwrap();
            ids.insert(id.to_owned());
            if !compatible(row) {
                continue;
            }
            let security = u
                .query_pairs()
                .find(|(k, _)| k == "security")
                .map(|(_, v)| v.into_owned())
                .unwrap_or_default();
            let endpoint = (
                row["protocol"].as_str().unwrap().to_owned(),
                u.host_str().unwrap_or_default().to_ascii_lowercase(),
                u.port(),
                row["transport"].as_str().unwrap().to_owned(),
                security,
            );
            for label in [None, Some(row["name"].as_str().unwrap().to_owned())] {
                keys.entry((endpoint.clone(), label))
                    .and_modify(|v| *v = None)
                    .or_insert_with(|| Some(id.to_owned()));
            }
        }
        (keys, ids)
    };
    let (before, old_ids) = index(&old);
    let (after, new_ids) = index(new);
    let mut changes = Rotations::new();
    for (key, from) in before {
        if let (Some(from), Some(Some(to))) = (from, after.get(&key))
            && !new_ids.contains(&from)
            && !old_ids.contains(to)
        {
            changes.insert(from, to.clone());
        }
    }
    Ok(changes)
}

impl Source {
    fn excluded(&self, row: &V) -> bool {
        let name = row["name"].as_str().unwrap_or("").to_lowercase();
        self.countries
            .iter()
            .any(|c| row["region"] == c.to_ascii_uppercase())
            || self
                .exclude
                .iter()
                .any(|w| name.contains(&w.to_lowercase()))
    }
    fn replace(&mut self, body: String, usage: V, now: u64) -> Result<Rotations> {
        let profiles = parser::profiles(&body)?;
        if !profiles
            .iter()
            .any(|(r, u)| compatible(r) && engine::outbound(u, "test").is_ok())
        {
            return Err("no supported nodes");
        }
        let changes = if self.body == body {
            Rotations::new()
        } else {
            rotations(&self.body, &profiles)?
        };
        self.body = body;
        self.updated = now;
        self.usage = usage;
        Ok(changes)
    }
    fn fetch(&mut self, now: u64) -> Result<Rotations> {
        let (body, usage) = feed::download_as(
            self.url.as_deref().ok_or("offline source")?,
            self.device.as_deref(),
            self.agent.as_deref(),
        )?;
        self.replace(body, usage, now)
    }
}
fn compatible(row: &V) -> bool {
    row["reason"].is_null() || row["reason"] == "unverified"
}
fn favorite_ids(value: &V) -> Result<BTreeSet<String>> {
    let ids: BTreeSet<String> =
        serde_json::from_value(value.clone()).map_err(|_| "invalid favorites")?;
    if ids.len() > 2000
        || ids
            .iter()
            .any(|id| id.len() != 24 || !id.bytes().all(|c| c.is_ascii_hexdigit()))
    {
        return Err("invalid favorites");
    }
    Ok(ids)
}
impl Catalog {
    fn route_version(&self) -> String {
        use base64::Engine;
        use sha2::{Digest, Sha256};
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(
            serde_json::to_vec(&self.routes).expect("serializable routes"),
        ))
    }
    pub fn due_lists(&self, now: u64) -> Vec<String> {
        self.remote_lists
            .iter()
            .filter(|(_, l)| now.saturating_sub(l.updated) >= l.hours * 3600)
            .map(|(name, _)| name.clone())
            .collect()
    }
    fn update_list(&mut self, r: &V, now: u64) -> Result<()> {
        let name = text(r, "name")?.trim();
        let existing = self.remote_lists.get(name);
        if name.is_empty()
            || name.len() > 160
            || name.chars().any(char::is_control)
            || (existing.is_some() && r.get("url").is_some())
        {
            return Err("invalid list name");
        }
        let (url, hours) = if let Some(source) = existing {
            (source.url.clone(), source.hours)
        } else {
            if r["scheduled"] == true
                || self.routes.lists.iter().any(|l| l.name == name)
                || self.remote_lists.len() >= 64
            {
                return Err("invalid list name");
            }
            let hours = r["hours"]
                .as_u64()
                .filter(|h| matches!(h, 1 | 6 | 12 | 24 | 168))
                .ok_or("interval")?;
            (text(r, "url")?.to_owned(), hours)
        };
        let (body, _) = feed::download(&url)?;
        self.replace_list(name, &body)?;
        self.remote_lists.insert(
            name.into(),
            RemoteList {
                url,
                hours,
                updated: now,
            },
        );
        Ok(())
    }
    fn replace_list(&mut self, name: &str, body: &str) -> Result<()> {
        if body.len() > engine::ROUTE_BYTES {
            return Err("route limit");
        }
        let mut proxy = vec![];
        let mut networks = BTreeSet::new();
        for line in body.lines() {
            let entry = line.split('#').next().unwrap_or("").trim();
            if entry.is_empty() || entry.starts_with("//") {
                continue;
            }
            if proxy.len() + networks.len() >= 100_000 {
                return Err("route limit");
            }
            if entry.starts_with("geoip:") || entry.starts_with("geosite:") {
                return Err("invalid domain");
            }
            if entry.contains('/')
                || entry.contains(':')
                || entry.parse::<std::net::IpAddr>().is_ok()
            {
                networks.insert(entry.to_owned());
            } else if !entry.contains('.') || entry.bytes().all(|c| c.is_ascii_digit() || c == b'.')
            {
                return Err("invalid domain");
            } else {
                proxy.push(entry.to_owned())
            }
        }
        if proxy.is_empty() && networks.is_empty() {
            return Err("empty list");
        }
        let mut routes = self.routes.clone();
        let networks = networks.into_iter().collect();
        if let Some(list) = routes.lists.iter_mut().find(|l| l.name == name) {
            list.proxy = proxy;
            list.networks = networks;
        } else {
            routes.lists.push(engine::RouteList {
                sources: vec![],
                name: name.into(),
                proxy,
                networks,
                disabled: false,
                interface: None,
            });
        }
        routes.normalize_domains();
        routes.validate()?;
        self.routes = routes;
        Ok(())
    }
    pub fn change(&mut self, action: &str, r: &V, now: u64) -> Result<()> {
        if matches!(action, "fetch-list" | "routes")
            && r.get("routeVersion")
                .is_some_and(|v| *v != self.route_version())
        {
            return Err("state changed");
        }
        match action {
            "transport" => {
                let id = text(r, "id")?;
                let options: crate::transport::Options =
                    serde_json::from_value(r["options"].clone()).map_err(|_| "invalid options")?;
                if let Some(expected) = r.get("expected")
                    && *expected != json!(self.transport.get(id))
                {
                    return Err("state changed");
                }
                if options == crate::transport::Options::default() {
                    if r["missing"] == true
                        && !self.build()?.0["missingTransport"]
                            .as_array()
                            .is_some_and(|ids| ids.iter().any(|v| v == id))
                    {
                        return Err("state changed");
                    }
                    self.transport.remove(id);
                } else {
                    let report = self.build()?.0;
                    if !report["nodes"]
                        .as_array()
                        .ok_or("nodes")?
                        .iter()
                        .any(|n| n["id"] == id && n["enabled"] == true)
                    {
                        return Err("not eligible");
                    }
                    if self.transport.len() >= 2000 && !self.transport.contains_key(id) {
                        return Err("total limit");
                    }
                    self.transport.insert(id.into(), options);
                }
            }
            "unsubscribe" => {
                let name = text(r, "name")?;
                let source = self
                    .sources
                    .get(name)
                    .filter(|s| s.url.is_some())
                    .ok_or("unknown source")?;
                if r["updated"] != source.updated {
                    return Err("state changed");
                }
                self.sources.remove(name);
                // Keep shared IDs and favorite history. Never silently unpin a removed endpoint.
                if self.selected.is_some() && self.build()?.1.is_empty() {
                    return Err("pinned subscription");
                }
            }
            "favorites" => {
                if let Some(expected) = r.get("expected")
                    && expected != &json!(self.favorites)
                {
                    return Err("state changed");
                }
                let mode = text(r, "mode")?;
                if !matches!(mode, "all" | "only" | "prefer") {
                    return Err("invalid favorite mode");
                }
                self.favorites = Some(favorite_ids(&r["ids"])?);
                self.favorite_mode = mode.into();
            }
            "fetch-list" => self.update_list(r, now)?,
            "routes" => {
                self.routes = serde_json::from_value(r["routes"].clone()).map_err(|_| "routes")?;
                self.routes.normalize_domains();
                self.routes.validate()?;
                self.remote_lists
                    .retain(|name, _| self.routes.lists.iter().any(|l| l.name == *name));
            }
            "add" => {
                let s = self.sources.entry(MANUAL.into()).or_default();
                let input = text(r, "links")?.trim();
                if input.len() > 65536 {
                    return Err("manual input limit");
                }
                for line in input.lines() {
                    let u = parser::link(line.trim())?;
                    if !matches!(
                        u.scheme(),
                        "ss" | "vmess"
                            | "trojan"
                            | "vless"
                            | "hy2"
                            | "hysteria2"
                            | "http"
                            | "socks5"
                    ) {
                        return Err("unsupported manual protocol");
                    }
                }
                let mut body = s.body.clone();
                for line in input.lines().map(str::trim) {
                    if !body.lines().any(|x| x == line) {
                        body.push_str(line);
                        body.push('\n')
                    }
                }
                s.replace(body, V::Null, now)?;
            }
            "select" | "toggle" => {
                let id = text(r, "id")?;
                if action == "select" && id == "auto" {
                    self.selected = None;
                    return Ok(());
                }
                let (report, _) = self.build()?;
                if !report["nodes"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|n| n["id"] == id && n["eligible"] == true)
                {
                    return Err("not eligible");
                }
                if action == "select" {
                    self.selected = Some(id.to_string())
                } else if r["enabled"] == true {
                    self.disabled.remove(id);
                } else if r["enabled"] == false {
                    self.disabled.insert(id.to_string());
                } else {
                    return Err("enabled must be boolean");
                }
            }
            _ => {
                let name = text(r, "name")?;
                if name.len() > 64
                    || !name
                        .chars()
                        .all(|c| c.is_alphanumeric() || " _-".contains(c))
                {
                    return Err("invalid source");
                }
                if action == "refresh"
                    && self.favorites.is_none()
                    && let Some(ids) = r.get("legacy")
                {
                    self.favorites = Some(favorite_ids(ids)?);
                }
                let changes = match action {
                    "import" | "subscribe" => {
                        if action == "subscribe" {
                            let url = feed::endpoint(text(r, "url")?)?;
                            if self
                                .sources
                                .keys()
                                .any(|n| n.to_lowercase() == name.to_lowercase())
                            {
                                return Err("source already exists");
                            }
                            if self
                                .sources
                                .values()
                                .filter_map(|s| s.url.as_deref())
                                .any(|v| feed::endpoint(v).is_ok_and(|old| old == url))
                            {
                                return Err("duplicate subscription");
                            }
                        }
                        if !self.sources.contains_key(name)
                            && self.sources.keys().filter(|n| n.as_str() != MANUAL).count() >= 8
                        {
                            return Err("source limit");
                        }
                        if self
                            .sources
                            .get(name)
                            .is_some_and(|s| action == "subscribe" || s.url.is_some())
                        {
                            return Err("source already exists");
                        }
                        let s = self.sources.entry(name.into()).or_default();
                        if action == "subscribe" {
                            s.device = r["device"]
                                .as_str()
                                .map(str::trim)
                                .filter(|x| !x.is_empty())
                                .map(String::from);
                            s.agent = r["agent"]
                                .as_str()
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(String::from);
                            s.url = Some(text(r, "url")?.into());
                            s.fetch(now)?
                        } else {
                            s.replace(text(r, "body")?.into(), V::Null, now)?
                        }
                    }
                    "refresh" => self
                        .sources
                        .get_mut(name)
                        .ok_or("unknown source")?
                        .fetch(now)?,
                    "policy" => {
                        let s = self.sources.get_mut(name).ok_or("unknown source")?;
                        s.hours = r["hours"]
                            .as_u64()
                            .filter(|h| matches!(h, 0 | 1 | 3 | 6 | 12 | 24))
                            .ok_or("interval")?;
                        s.exclude = list(&r["exclude"])?;
                        s.countries = list(&r["countries"])?;
                        if s.countries
                            .iter()
                            .any(|x| x.len() != 2 || !x.bytes().all(|b| b.is_ascii_alphabetic()))
                        {
                            return Err("country");
                        }
                        return Ok(());
                    }
                    _ => return Err("action"),
                };
                if !changes.is_empty() {
                    self.migrate(name, changes)?;
                }
            }
        }
        Ok(())
    }
    fn migrate(&mut self, source: &str, changes: Rotations) -> Result<()> {
        // Old IDs may still belong to manual keys or other subscriptions.
        let mut shared = BTreeSet::new();
        for (name, other) in &self.sources {
            if name == source {
                continue;
            }
            for (row, _) in parser::profiles(&other.body)? {
                let id = row["id"].as_str().unwrap();
                if changes.contains_key(id) {
                    shared.insert(id.to_owned());
                }
            }
        }
        let transfer = |ids: &mut BTreeSet<String>| {
            for (from, to) in &changes {
                if ids.contains(from) {
                    if !shared.contains(from) {
                        ids.remove(from);
                    }
                    ids.insert(to.clone());
                }
            }
        };
        if let Some(ids) = &mut self.favorites {
            transfer(ids);
            if ids.len() > 2000 {
                return Err("invalid favorites");
            }
        }
        transfer(&mut self.disabled);
        for options in self.transport.values_mut() {
            if let Some(via) = options.via.as_ref()
                && !shared.contains(via)
                && let Some(to) = changes.get(via)
            {
                options.via = Some(to.clone());
            }
        }
        for (from, to) in &changes {
            if let Some(opts) = self.transport.get(from).cloned() {
                if self
                    .transport
                    .get(to)
                    .is_some_and(|existing| *existing != opts)
                {
                    return Err("transport conflict");
                }
                self.transport.insert(to.clone(), opts);
                if !shared.contains(from) {
                    self.transport.remove(from);
                }
            }
        }
        if self.transport.len() > 2000 {
            return Err("total limit");
        }
        if let Some(id) = &mut self.selected
            && !shared.contains(id)
            && let Some(to) = changes.get(id)
        {
            *id = to.clone();
        }
        for g in &mut self.routes.groups {
            let mut extra = vec![];
            for id in &mut g.members {
                if let Some(to) = changes.get(id) {
                    if shared.contains(id) {
                        extra.push(to.clone());
                    } else {
                        *id = to.clone();
                    }
                }
            }
            g.members.extend(extra);
            let mut seen = BTreeSet::new();
            g.members.retain(|id| seen.insert(id.clone()));
        }
        Ok(())
    }
    pub fn restore_favorites(&mut self, previous: &Catalog) -> Result<()> {
        let missing = "no matching favorites";
        let favorites = self.favorites.as_mut().ok_or(missing)?;
        let mut absent = favorites.clone();
        let mut matches = Rotations::new();
        for (name, source) in &self.sources {
            let current = parser::profiles(&source.body)?;
            for (row, _) in &current {
                absent.remove(row["id"].as_str().ok_or("id")?);
            }
            if name != MANUAL
                && let Some(old) = previous.sources.get(name)
                && old.url == source.url
                && old.body != source.body
            {
                matches.extend(rotations(&old.body, &current)?);
            }
        }
        let mut restored = false;
        for id in absent {
            if let Some(to) = matches.remove(&id) {
                favorites.remove(&id);
                favorites.insert(to);
                restored = true;
            }
        }
        if restored { Ok(()) } else { Err(missing) }
    }

    pub fn due(&self, now: u64) -> Vec<String> {
        self.sources
            .iter()
            .filter(|(_, s)| {
                s.url.is_some() && s.hours > 0 && now.saturating_sub(s.updated) >= 3600 * s.hours
            })
            .map(|(name, _)| name.clone())
            .collect()
    }
    pub fn probe_pool(mut self) -> Result<V> {
        self.selected = None;
        self.favorite_mode.clear();
        Ok(json!({"outbounds": self.build()?.1}))
    }

    pub fn build(&self) -> Result<(V, Vec<V>)> {
        self.build_inner(false)
    }

    pub fn sing_box_list(&self) -> Result<V> {
        Ok(self.build_inner(true)?.0)
    }

    fn build_inner(&self, check_sing_box: bool) -> Result<(V, Vec<V>)> {
        let mut has_favorite = false;
        let mut rows = vec![];
        let mut nodes = BTreeMap::new();
        let mut wanted = BTreeSet::new();
        let mut sources = vec![];
        for (name, s) in &self.sources {
            let profiles = parser::profiles(&s.body)?;
            sources.push(json!({"name":name,"manual":name==MANUAL,"online":s.url.is_some(),"count":profiles.len(),"updated":s.updated,"usage":s.usage,"hours":s.hours,"countries":s.countries,"exclude":s.exclude}));
            for (mut row, u) in profiles {
                if rows.len() >= 2000 {
                    return Err("total limit");
                }
                let id = row["id"].as_str().ok_or("id")?.to_owned();
                let blocked = s.excluded(&row);
                let result = engine::outbound(&u, &format!("node-{id}"));
                if let Ok(out) = &result
                    && row["transport"] == "xhttp"
                {
                    let settings = &out["streamSettings"]["xhttpSettings"];
                    row["xhttpMode"] = settings["mode"].clone();
                    row["xmux"] = json!(settings["extra"]["xmux"].is_object());
                }
                let supported = compatible(&row);
                let eligible = supported && !blocked && result.is_ok();
                let enabled = eligible && !self.disabled.contains(&id);
                row["reason"] = if blocked {
                    json!("excluded")
                } else if supported {
                    json!(result.as_ref().err())
                } else {
                    row["reason"].clone()
                };
                row["eligible"] = json!(eligible);
                row["enabled"] = json!(enabled);
                row["source"] = json!(name);
                let favorite = self.favorites.as_ref().is_some_and(|ids| ids.contains(&id));
                has_favorite |= enabled && favorite;
                if let Ok(ref out) = result {
                    row["capabilities"] = crate::transport::capabilities(out);
                    if let Some(options) = self.transport.get(&id) {
                        row["options"] = json!(options);
                    }
                }
                if enabled
                    && self
                        .selected
                        .as_ref()
                        .map_or(self.favorite_mode != "only" || favorite, |x| x == &id)
                {
                    wanted.insert(id.clone());
                }
                if check_sing_box {
                    // Inspect even disabled and unselected profiles, without changing eligibility.
                    row["singBoxError"] = if supported {
                        let validation = result.and_then(|mut out| {
                            if let Some(options) = self.transport.get(&id) {
                                crate::transport::apply(&mut out, options)?;
                            }
                            crate::singbox::outbound(&out)
                        });
                        json!(validation.err())
                    } else {
                        row["reason"].clone()
                    };
                } else if enabled {
                    nodes.insert(id, result?);
                }
                rows.push(row);
            }
        }
        // Retain overrides if a feed temporarily drops a profile. Explicit
        // removal is required before the profile may return without its hop.
        let mut missing = self
            .transport
            .keys()
            .map(String::as_str)
            .collect::<BTreeSet<_>>();
        for row in &rows {
            missing.remove(row["id"].as_str().unwrap_or_default());
        }
        if self.favorite_mode == "only" && !has_favorite {
            return Err("no enabled favorites");
        }
        Ok((
            json!({"missingTransport":missing,"routeVersion":self.route_version(),"remoteLists":self.remote_lists.iter().map(|(name,l)|json!({"name":name,"hours":l.hours,"updated":l.updated})).collect::<Vec<_>>(),"favorites":self.favorites,"favoriteMode":self.favorite_mode,"routes":self.routes,"sources":sources,"nodes":rows,"selected":self.selected,"outbounds":wanted.len()}),
            if check_sing_box {
                vec![]
            } else {
                crate::transport::assemble(nodes, &wanted, &self.transport)?
            },
        ))
    }
}
#[cfg(test)]
mod list_tests {
    use super::*;
    #[test]
    fn update_preserves_last_good_and_private_origin() {
        let mut c = Catalog::default();
        c.replace_list(
            "demo",
            "# foo\n*.Test.example\ntest.example\n203.0.113.0/24",
        )
        .unwrap();
        c.routes.lists[0].interface = Some("wg0".into());
        c.remote_lists.insert(
            "demo".into(),
            RemoteList {
                url: "https://private.example/token".into(),
                hours: 1,
                updated: 100,
            },
        );
        assert!(c.due_lists(3699).is_empty());
        assert_eq!(c.due_lists(3700), ["demo"]);
        for body in ["#empty", "<html>", "bad..example", "192.0.2.0/0", "*."] {
            assert!(c.replace_list("demo", body).is_err());
        }
        assert_eq!(c.routes.lists[0].proxy, ["test.example"]);
        let stale = c.route_version();
        c.replace_list("demo", "new.example").unwrap();
        assert_eq!(
            c.change("routes", &json!({"routeVersion":stale,"routes":{}}), 101),
            Err("state changed")
        );
        assert_eq!(c.routes.lists[0].interface.as_deref(), Some("wg0"));
        assert!(!c.build().unwrap().0.to_string().contains("token"));
        c.change("routes", &json!({"routes":{}}), 101).unwrap();
        assert!(c.remote_lists.is_empty());
    }
}

#[cfg(test)]
mod subscription_tests {
    use super::*;
    #[test]
    fn manual_does_not_consume_a_feed_slot_and_duplicates_stay_private() {
        let mut c = Catalog::default();
        c.change("add", &json!({"links":"trojan://demo@example.org:443"}), 1)
            .unwrap();
        for i in 0..8 {
            let name = format!("Feed {i}");
            c.change(
                "import",
                &json!({"name":name,"body":format!("trojan://demo{i}@example.org:443")}),
                2,
            )
            .unwrap();
            c.sources.get_mut(&name).unwrap().url = Some(format!("https://example.org/secret/{i}"));
        }
        for (name, url, reason) in [
            ("feed 0", "https://example.org/new", "source already exists"),
            (
                "Other",
                "https://EXAMPLE.ORG:443/secret/0",
                "duplicate subscription",
            ),
            ("Other", "https://example.org/new", "source limit"),
        ] {
            assert_eq!(
                c.change("subscribe", &json!({"name":name,"url":url}), 3),
                Err(reason)
            );
        }
        assert_eq!(
            c.change("unsubscribe", &json!({"name":"Feed 0","updated":1}), 3),
            Err("state changed")
        );
        c.change("unsubscribe", &json!({"name":"Feed 0","updated":2}), 3)
            .unwrap();
        let (report, nodes) = c.build().unwrap();
        assert_eq!(nodes.len(), 8);
        assert!(!report.to_string().contains("secret"));
        assert_eq!(c.sources.len(), 8);
    }
}
