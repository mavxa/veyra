use crate::{Result, V, json};

fn range(v: &V, limit: u64) -> bool {
    if let Some(n) = v.as_u64() {
        return n <= limit;
    }
    let Some(s) = v.as_str() else { return false };
    let (a, b) = s.split_once('-').unwrap_or((s, s));
    matches!((a.parse::<u64>(), b.parse::<u64>()),(Ok(lo),Ok(hi)) if lo<=hi && hi<=limit)
}

fn token(v: &V) -> bool {
    v.as_str().is_some_and(|s| {
        s.len() <= 128
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
    })
}

fn xmux(v: &V) -> bool {
    let Some(fields) = v.as_object() else {
        return false;
    };
    let positive = |key: &str| fields.get(key).is_some_and(|x| !range(x, 0));
    !(positive("maxConnections") && positive("maxConcurrency"))
        && fields.iter().all(|(k, v)| match k.as_str() {
            "maxConnections" | "maxConcurrency" => range(v, 1024),
            "cMaxReuseTimes" | "hMaxRequestTimes" | "hMaxReusableSecs" => range(v, 1_000_000),
            "hKeepAlivePeriod" => v.as_u64().is_some_and(|n| n <= 86400),
            _ => false,
        })
}

// Only import transport parameters. Nested streams can override dial settings.
pub fn settings(host: &str, path: &str, mode: &str, raw: &str) -> Result<V> {
    let mode = if mode.is_empty() { "auto" } else { mode };
    if !matches!(mode, "auto" | "stream-up" | "stream-one" | "packet-up") {
        return Err("xhttp mode");
    }
    let mut settings = json!({"host":host,"path":path,"mode":mode});
    if raw.is_empty() {
        return Ok(settings);
    }
    if raw.len() > 16384 {
        return Err("extra");
    }
    let mut extra: V = serde_json::from_str(raw).map_err(|_| "extra")?;
    let fields = extra.as_object_mut().ok_or("extra")?;
    // Xray uses sessionID* names. Reject contradictory aliases.
    for (alias, key) in [
        ("sessionKey", "sessionIDKey"),
        ("sessionPlacement", "sessionIDPlacement"),
    ] {
        if let Some(value) = fields.remove(alias) {
            if fields.get(key).is_some_and(|existing| existing != &value) {
                return Err("extra");
            }
            fields.insert(key.into(), value);
        }
    }
    // Provider metadata has no corresponding Xray transport option.
    if fields
        .remove("xProxyRole")
        .is_some_and(|role| role != "main" && role != "cdn")
    {
        return Err("unsupported extra");
    }
    for (key, value) in fields.iter() {
        let ok = match key.as_str() {
            "xPaddingPlacement" => matches!(
                value.as_str(),
                Some("cookie" | "header" | "query" | "queryInHeader")
            ),
            "xPaddingMethod" => matches!(value.as_str(), Some("tokenish" | "repeat-x")),
            "sessionIDPlacement" | "seqPlacement" => {
                matches!(value.as_str(), Some("path" | "cookie" | "header" | "query"))
            }
            "xmux" => xmux(value),
            "noGRPCHeader" | "noSSEHeader" | "xPaddingObfsMode" => value.is_boolean(),
            "xPaddingBytes" => {
                range(value, 65536) && !value.to_string().trim_matches('"').starts_with('0')
            }
            "scMaxEachPostBytes" | "uplinkChunkSize" => range(value, 16_777_216),
            "scMinPostsIntervalMs" | "scStreamUpServerSecs" => range(value, 60000),
            "scMaxBufferedPosts" | "scMaxConcurrentPosts" => {
                value.as_u64().is_some_and(|n| n <= 1024)
            }
            "serverMaxHeaderBytes" => value.as_u64().is_some_and(|n| n <= 1_048_576),
            "uplinkHTTPMethod" => {
                value == "POST"
                    || (matches!(value.as_str(), Some("GET" | "OPTIONS")) && mode == "packet-up")
            }
            "uplinkDataPlacement" => {
                value == "auto"
                    || value == "body"
                    || (mode == "packet-up" && (value == "header" || value == "cookie"))
            }
            "uplinkDataKey" | "xPaddingHeader" | "xPaddingKey" | "sessionIDKey" | "seqKey" => {
                token(value)
            }
            "headers" => value.as_object().is_some_and(|h| {
                h.iter().all(|(k, v)| {
                    !k.is_empty()
                        && !k.eq_ignore_ascii_case("host")
                        && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                        && v.as_str().is_some_and(|s| !s.chars().any(char::is_control))
                })
            }),
            _ => return Err("unsupported extra"),
        };
        if !ok {
            return Err("extra");
        }
    }
    settings["extra"] = extra;
    Ok(settings)
}

#[test]
fn packet_up_aliases() {
    let mut extra = json!({"sessionPlacement":"header","sessionKey":"X-Session","seqPlacement":"cookie","xPaddingPlacement":"cookie","xPaddingMethod":"tokenish","uplinkHTTPMethod":"OPTIONS","xProxyRole":"cdn"});
    let cfg = settings("", "/", "packet-up", &extra.to_string()).unwrap();
    assert_eq!(cfg["extra"]["sessionIDKey"], "X-Session");
    assert!(cfg["extra"].get("xProxyRole").is_none());
    extra["sessionIDKey"] = json!("conflict");
    assert!(settings("", "/", "packet-up", &extra.to_string()).is_err());
}
