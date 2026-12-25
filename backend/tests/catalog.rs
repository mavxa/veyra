use serde_json::json;
use veyra::catalog::Catalog;
fn key(i: u8) -> String {
    format!("trojan://synthetic-{i}@example.org:443#DE-{i}")
}
#[test]
fn refresh_keeps_seven_keys_and_filters_without_leaks() {
    let mut c = Catalog::default();
    let links = (0..7).map(key).collect::<Vec<_>>().join("\n");
    c.change("add", &json!({"links":links}), 1).unwrap();
    let import = |body: String| json!({"name":"Primary","body":body});
    c.change("import", &import(format!("{}\n{}", key(1), key(8))), 2)
        .unwrap();
    let (report, nodes) = c.build().unwrap();
    assert_eq!(nodes.len(), 8);
    assert!(!report.to_string().contains("synthetic-"));
    let id = &report["nodes"][0]["id"];
    c.change("toggle", &json!({"id":id,"enabled":false}), 3)
        .unwrap();
    c.change(
        "policy",
        &json!({"name":"Primary","hours":6,"exclude":["lte"],"countries":["ru"]}),
        4,
    )
    .unwrap();
    c.change(
        "import",
        &import(format!(
            "{}\n{}\n{}\n{}",
            key(1),
            key(9),
            key(10).replace("DE", "RU"),
            key(11).replace("DE", "LTE")
        )),
        5,
    )
    .unwrap();
    let (report, nodes) = c.build().unwrap();
    assert_eq!(nodes.len(), 7);
    assert_eq!(report["sources"][0]["count"], 7);
    assert_eq!(report["nodes"][0]["enabled"], false);
    assert_eq!(report["nodes"][9]["reason"], "excluded");
    assert_eq!(report["nodes"][10]["reason"], "excluded");
    assert!(c.change("import", &import("bad".into()), 6).is_err());
    assert_eq!(c.build().unwrap().0, report);
}
