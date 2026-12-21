use super::*;

#[test]
fn status_rows_are_cleaned_text() {
    let out = r#"{ "rows": [
        { "label": "branch", "value": "task/x", "state": "ok" },
        { "label": "data", "value": 886, "state": "warn", "hint": "remote has 887" },
        { "label": "<b>html</b>", "value": "line\u0007one\ntwo" } ],
      "offer": ["map"], "note": "checked\nby hand" }"#;
    let StatusOut { rows, offer, note } = parse_status(out).unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[1].value, "886");
    assert_eq!(rows[1].hint.as_deref(), Some("remote has 887"));
    // Markup stays text (the webview draws it as such); control characters go.
    assert_eq!(rows[2].label, "<b>html</b>");
    assert_eq!(rows[2].value, "lineonetwo");
    assert_eq!(rows[2].state, RowState::Info);
    assert_eq!(offer, Some(vec!["map".to_string()]));
    assert_eq!(note.as_deref(), Some("checked\nby hand"));
}

#[test]
fn a_bad_status_is_one_error() {
    for (out, want) in [
        ("not json", "didn't print JSON"),
        ("[1]", "not an object"),
        ("{}", "no \"rows\""),
        (r#"{ "rows": [ { "value": "x" } ] }"#, "rows[0] has no label"),
        (r#"{ "rows": [ { "label": "x", "state": "fine" } ] }"#, "isn't one of"),
        (r#"{ "rows": [], "offer": "map" }"#, "\"offer\""),
    ] {
        let err = parse_status(out).unwrap_err();
        assert!(err.contains(want), "{out}: {err}");
    }
}

#[test]
fn long_text_is_cut() {
    let long = "x".repeat(MAX_VALUE + 50);
    let out = format!(r#"{{ "rows": [ {{ "label": "l", "value": "{long}" }} ] }}"#);
    let StatusOut { rows, .. } = parse_status(&out).unwrap();
    assert_eq!(rows[0].value.chars().count(), MAX_VALUE);
    assert!(rows[0].value.ends_with('…'));
    let many: Vec<String> = (0..MAX_ROWS + 5).map(|i| format!(r#"{{ "label": "r{i}" }}"#)).collect();
    let StatusOut { rows, .. } = parse_status(&format!(r#"{{ "rows": [{}] }}"#, many.join(","))).unwrap();
    assert_eq!(rows.len(), MAX_ROWS);
}

#[test]
fn previews_read_changes_refusals_and_state() {
    let p = parse_preview(
        r#"{ "changes": [ { "label": "12.2", "before": "000886", "after": "000887" } ],
             "note": "also seen by Staging builds", "state": "W/\"abc\"" }"#,
    )
    .unwrap();
    assert_eq!(p.changes[0].after, "000887");
    assert_eq!(p.state.as_deref(), Some("W/\"abc\""));
    let r = parse_preview(r#"{ "refuse": "000887 is taken" }"#).unwrap();
    assert!(r.changes.is_empty());
    assert_eq!(r.refuse.as_deref(), Some("000887 is taken"));
    assert!(parse_preview(r#"{ "note": "x" }"#).unwrap_err().contains("no \"changes\""));
    let many: Vec<String> = (0..MAX_CHANGES + 1).map(|i| format!(r#"{{ "label": "c{i}" }}"#)).collect();
    assert!(parse_preview(&format!(r#"{{ "changes": [{}] }}"#, many.join(","))).is_err());
}

#[test]
fn the_digest_sees_any_change() {
    let a = parse_preview(r#"{ "changes": [ { "label": "v", "before": "1", "after": "2" } ], "state": "e1" }"#).unwrap();
    let mut b = a.clone();
    assert_eq!(digest(&a), digest(&b));
    b.state = Some("e2".into());
    assert_ne!(digest(&a), digest(&b), "the remote's ETag moved");
    let mut c = a.clone();
    c.changes[0].after = "3".into();
    assert_ne!(digest(&a), digest(&c));
}

fn pending(id: &str, confirmed: bool, waiter: Option<mpsc::Sender<Answer>>) -> Pending {
    let out = PreviewOut { changes: Vec::new(), note: None, refuse: None, state: None };
    Pending {
        digest: digest(&out),
        preview: Preview {
            id: id.into(),
            project_id: "p".into(),
            plugin_id: "tw".into(),
            action_id: "map".into(),
            title: "tw: map".into(),
            out,
            asked_by: waiter.as_ref().map(|_| "session".into()),
        },
        revision: None,
        values: HashMap::new(),
        made: Instant::now(),
        confirmed,
        waiter,
    }
}

#[test]
fn only_a_confirmed_preview_runs_and_only_once() {
    let mut pv = Previews::default();
    pv.insert(pending("a", false, None));
    let err = pv.take_confirmed("a", "p", "tw", "map").err().unwrap();
    assert!(err.contains("hasn't been confirmed"), "{err}");

    pv.by_id.get_mut("a").unwrap().confirmed = true;
    let err = pv.take_confirmed("a", "p", "tw", "upload").err().unwrap();
    assert!(err.contains("another action"), "{err}");
    assert!(pv.take_confirmed("a", "p", "tw", "map").is_ok());
    let err = pv.take_confirmed("a", "p", "tw", "map").err().unwrap();
    assert!(err.contains("already used"), "{err}");
}

#[test]
fn an_asking_session_hears_cancel_and_expiry() {
    let mut pv = Previews::default();
    let (tx, rx) = mpsc::channel();
    pv.insert(pending("a", false, Some(tx)));
    assert_eq!(pv.asked().len(), 1);
    pv.cancel("a");
    assert_eq!(rx.try_recv(), Ok(Answer::Declined));
    assert!(pv.asked().is_empty());

    let (tx, rx) = mpsc::channel();
    pv.insert(pending("b", false, Some(tx)));
    pv.sweep(Instant::now() + PREVIEW_TTL);
    assert_eq!(rx.try_recv(), Ok(Answer::Declined));
    assert!(pv.by_id.is_empty());
}

#[cfg(windows)]
mod runs {
    use super::*;

    fn cmd(line: &str) -> Vec<String> {
        vec!["cmd.exe".into(), "/d".into(), "/c".into(), line.into()]
    }

    #[test]
    fn output_comes_back() {
        // A batch file: `cmd /c` with quotes in its line would see Rust's escaping.
        let dir = std::env::temp_dir().join(format!("wb-card-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("status.cmd");
        std::fs::write(&script, "@echo {\"rows\":[{\"label\":\"%WB_PREVIEW_ID%\"}]}\r\n").unwrap();
        let env = [("WB_PREVIEW_ID".to_string(), "abc".to_string())];
        let argv = cmd(&script.to_string_lossy());
        let out = run_captured(&argv, &dir, &env, Duration::from_secs(10)).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        let StatusOut { rows, .. } = parse_status(&out).unwrap();
        assert_eq!(rows[0].label, "abc");
    }

    #[test]
    fn a_failure_says_how() {
        let dir = std::env::temp_dir();
        let err = run_captured(&cmd("echo boom 1>&2 & exit 3"), &dir, &[], Duration::from_secs(10)).unwrap_err();
        assert!(err.starts_with("exited 3") && err.contains("boom"), "{err}");
    }

    #[test]
    fn a_slow_command_is_stopped() {
        let dir = std::env::temp_dir();
        let start = Instant::now();
        let argv = ["ping.exe", "-n", "30", "127.0.0.1"].map(String::from);
        let err = run_captured(&argv, &dir, &[], Duration::from_secs(1)).unwrap_err();
        assert!(err.contains("didn't answer in 1 s"), "{err}");
        assert!(start.elapsed() < Duration::from_secs(5));
    }
}
