use super::*;

fn temp_dir(tag: &str) -> PathBuf {
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
    let dir = std::env::temp_dir().join(format!("wb-noise-{tag}-{nanos}"));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn git(dir: &Path, args: &[&str]) -> String {
    git_run(dir, args).unwrap_or_else(|e| panic!("git {args:?}: {e}"))
}

fn write(dir: &Path, path: &str, text: &str) {
    let p = dir.join(path);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, text).unwrap();
}

fn read(dir: &Path, path: &str) -> String {
    std::fs::read_to_string(dir.join(path)).unwrap()
}

/// A repo on `main` with two font assets, a material and a script committed, and a
/// branch `other` where a font asset differs. None when git is missing.
fn repo(dir: &Path) -> Option<PathBuf> {
    which::which("git").ok()?;
    let r = dir.join("r");
    std::fs::create_dir_all(&r).unwrap();
    for args in [
        &["init", "-q", "-b", "main"][..],
        &["config", "user.email", "t@example.com"],
        &["config", "user.name", "Test"],
        &["config", "core.autocrlf", "false"],
    ] {
        git(&r, args);
    }
    write(&r, "Assets/Fonts/Inter SDF.asset", "glyphs: 1\n");
    write(&r, "Assets/Fonts/AvenirNext-Bold.asset", "glyphs: 2\n");
    write(&r, "Assets/FX/UI_RewardFX_Glow.mat", "color: red\n");
    write(&r, "Assets/Scripts/Game.cs", "class Game {}\n");
    git(&r, &["add", "-A"]);
    git(&r, &["commit", "-qm", "one"]);
    git(&r, &["checkout", "-qb", "other"]);
    write(&r, "Assets/Fonts/Inter SDF.asset", "glyphs: 1\nkerning: other\n");
    git(&r, &["commit", "-qam", "other's font"]);
    git(&r, &["checkout", "-q", "main"]);
    Some(r)
}

fn unity() -> Vec<String> {
    patterns_in(&template(true))
}

#[test]
fn patterns_come_from_the_note_and_match_by_name_or_path() {
    let p = patterns_in("# Noise\n\n- `*SDF*.asset`\n* AvenirNext-*.asset\nAssets/FX/**/*.mat\n");
    assert_eq!(p, ["*SDF*.asset", "AvenirNext-*.asset", "Assets/FX/**/*.mat"]);
    assert!(matches("*SDF*.asset", "Assets/Fonts/Inter SDF.asset"));
    assert!(matches("*sdf*.ASSET", "Assets/Fonts/Inter SDF.asset"));
    assert!(!matches("*SDF*.asset", "Assets/Fonts/Inter SDF.asset.meta"));
    assert!(matches("Assets/FX/**/*.mat", "Assets/FX/a/b/x.mat"));
    assert!(matches("Assets/FX/**/*.mat", "Assets/FX/x.mat"));
    assert!(!matches("Assets/*.mat", "Assets/FX/x.mat"));
    assert!(matches("*_atlas_?.asset", "a/ui_atlas_1.asset"));
    assert!(template(false).lines().all(|l| l.starts_with('#')));
    assert_eq!(unity().len(), 4);
}

#[test]
fn noise_is_restored_and_brought_back_and_a_real_edit_stays() {
    let dir = temp_dir("restore");
    let Some(r) = repo(&dir) else { return };
    let saves = dir.join("saves");
    // The editor rewrote two fonts and made an atlas; you edited a script, and a
    // font for real (staged), and a session edited the material.
    write(&r, "Assets/Fonts/AvenirNext-Bold.asset", "glyphs: 2\nrebuilt: true\n");
    write(&r, "Assets/Fonts/Inter SDF.asset", "glyphs: 1\nrebuilt: true\n");
    write(&r, "Assets/UI/ui_atlas_3.asset", "new atlas\n");
    write(&r, "Assets/Scripts/Game.cs", "class Game { int x; }\n");
    write(&r, "Assets/FX/UI_RewardFX_Glow.mat", "color: blue\n");
    let edited = [r.join("Assets/FX/UI_RewardFX_Glow.mat").to_string_lossy().into_owned()];
    let s = scan(&r, &unity(), &edited).unwrap();
    let names = |fs: &[NoiseFile]| fs.iter().map(|f| f.path.clone()).collect::<Vec<_>>();
    assert_eq!(names(&s.noise), ["Assets/Fonts/AvenirNext-Bold.asset", "Assets/Fonts/Inter SDF.asset", "Assets/UI/ui_atlas_3.asset"]);
    assert_eq!(names(&s.held), ["Assets/FX/UI_RewardFX_Glow.mat"]);
    assert_eq!(s.held[0].held.as_deref(), Some("edited in a session"));
    assert_eq!(s.others, 1);
    let font = &s.noise[1];
    assert_eq!((font.added, font.removed, font.before, font.after), (Some(1), Some(0), Some(10), Some(24)));
    assert!(s.noise[2].untracked && s.noise[2].before.is_none());

    // Staged, a font is your edit: held too.
    git(&r, &["add", "Assets/Fonts/AvenirNext-Bold.asset"]);
    let s = scan(&r, &unity(), &edited).unwrap();
    assert_eq!(names(&s.noise), ["Assets/Fonts/Inter SDF.asset", "Assets/UI/ui_atlas_3.asset"]);

    let paths = names(&s.noise);
    let saved = restore(&saves, &r, &unity(), &paths, &edited).unwrap();
    assert_eq!(saved.files.len(), 2);
    assert_eq!(read(&r, "Assets/Fonts/Inter SDF.asset"), "glyphs: 1\n");
    assert!(!r.join("Assets/UI/ui_atlas_3.asset").exists());
    // What stays: the staged font, the script, the session's material.
    assert_eq!(read(&r, "Assets/Fonts/AvenirNext-Bold.asset"), "glyphs: 2\nrebuilt: true\n");
    assert_eq!(read(&r, "Assets/Scripts/Game.cs"), "class Game { int x; }\n");
    assert_eq!(read(&r, "Assets/FX/UI_RewardFX_Glow.mat"), "color: blue\n");
    assert!(scan(&r, &unity(), &edited).unwrap().noise.is_empty());
    assert!(restore(&saves, &r, &unity(), &paths, &edited).is_err());

    let listed = saved_for(&saves, &r);
    assert_eq!(listed.len(), 1);
    bring_back(&saves, &listed[0].id).unwrap();
    assert_eq!(read(&r, "Assets/Fonts/Inter SDF.asset"), "glyphs: 1\nrebuilt: true\n");
    assert_eq!(read(&r, "Assets/UI/ui_atlas_3.asset"), "new atlas\n");
    assert!(saved_for(&saves, &r).is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_checkout_blocked_only_by_noise_goes_through_once_it_is_restored() {
    let dir = temp_dir("checkout");
    let Some(r) = repo(&dir) else { return };
    write(&r, "Assets/Fonts/Inter SDF.asset", "glyphs: 1\nrebuilt: true\n");
    let blocked = git_run(&r, &["checkout", "other"]).unwrap_err();
    // The panel reads the refused files from git's own list: one per tab-indented line.
    assert!(blocked.contains("would be overwritten by checkout:"), "{blocked}");
    assert!(blocked.lines().any(|l| l == "\tAssets/Fonts/Inter SDF.asset"), "{blocked}");
    let s = scan(&r, &unity(), &[]).unwrap();
    assert_eq!((s.noise.len(), s.others), (1, 0));
    restore(&dir.join("saves"), &r, &unity(), &[s.noise[0].path.clone()], &[]).unwrap();
    git(&r, &["checkout", "-q", "other"]);
    assert_eq!(read(&r, "Assets/Fonts/Inter SDF.asset"), "glyphs: 1\nkerning: other\n");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_stash_of_only_noise_is_marked() {
    let dir = temp_dir("stash");
    let Some(r) = repo(&dir) else { return };
    write(&r, "Assets/Fonts/Inter SDF.asset", "glyphs: 1\nrebuilt: true\n");
    write(&r, "Assets/UI/ui_atlas_3.asset", "new atlas\n");
    git(&r, &["stash", "push", "-q", "--include-untracked", "-m", "noise"]);
    write(&r, "Assets/Fonts/Inter SDF.asset", "glyphs: 1\nrebuilt: again\n");
    write(&r, "Assets/Scripts/Game.cs", "class Game { int y; }\n");
    git(&r, &["stash", "push", "-q", "-m", "work"]);
    // Newest first: the work is stash@{0}, the noise stash@{1}.
    assert_eq!(noise_stashes(&r, &unity()), ["stash@{1}"]);
    assert!(noise_stashes(&r, &[]).is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn old_saved_copies_expire() {
    let dir = temp_dir("expire");
    let old = dir.join(format!("{}-0000beef", now() - KEEP_SECS - 10));
    std::fs::create_dir_all(&old).unwrap();
    let fresh = dir.join(format!("{}-0000cafe", now()));
    std::fs::create_dir_all(&fresh).unwrap();
    prune(&dir);
    assert!(!old.exists() && fresh.exists());
    assert!(bring_back(&dir, "../x").is_err());
    let _ = std::fs::remove_dir_all(&dir);
}
