use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
};

pub fn origin(raw: &str) -> Result<String> {
    let url = url::Url::parse(raw)?;
    ensure!(
        url.host_str().is_some()
            && (url.scheme() == "https"
                || (url.scheme() == "http"
                    && matches!(url.host_str(), Some("localhost" | "127.0.0.1"))))
            && url.username().is_empty()
            && url.password().is_none()
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none(),
        "Use an HTTPS origin or a localhost development server"
    );
    Ok(url.origin().ascii_serialization())
}

#[test]
fn validates_drive_origins() {
    assert_eq!(
        origin("https://example.org/").unwrap(),
        "https://example.org"
    );
    assert_eq!(
        origin("http://localhost:3210").unwrap(),
        "http://localhost:3210"
    );
    for bad in [
        "http://example.org",
        "https://user@example.org",
        "file:///tmp",
        "https://example.org/path",
        "https://example.org?token=x",
    ] {
        assert!(origin(bad).is_err());
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Item {
    pub id: String,
    pub parent: String,
    pub name: String,
    pub version: String,
    pub kind: String,
    pub size: u64,
}

pub use classy_fs::windows_component as component;

pub fn upload_name(path: &Path) -> Option<&str> {
    let name = path.file_name()?.to_str()?;
    (component(name)
        && !name.starts_with(['.', '~'])
        && !name.ends_with('~')
        && !matches!(
            path.extension()?.to_str()?.to_ascii_lowercase().as_str(),
            "tmp" | "swp" | "part" | "crdownload"
        ))
    .then_some(name)
}

pub fn creation_matches(current: &Item, written: &Item) -> bool {
    matches!(current.kind.as_str(), "note" | "file")
        && current.kind == written.kind
        && current.parent == written.parent
        && current.name == written.name
        && (current.version.is_empty() || current.id == written.id)
}

pub fn changed(current: &BTreeMap<PathBuf, Item>, next: &BTreeMap<PathBuf, Item>) -> Vec<PathBuf> {
    next.iter()
        .filter(|(path, item)| current.get(*path) != Some(*item))
        .map(|(path, _)| path.clone())
        .collect()
}

pub fn index(root: &Path, items: Vec<Item>) -> Result<BTreeMap<PathBuf, Item>> {
    let mut paths = BTreeMap::new();
    let mut by_id = HashMap::new();
    let mut names = HashMap::new();
    let mut skipped = std::collections::HashSet::new();
    for item in &items {
        ensure!(
            item.id != "root" && by_id.insert(&item.id, item).is_none(),
            "Invalid Drive identity"
        );
        if !component(&item.name) {
            skipped.insert(&item.id);
        }
        if let Some(other) = names.insert((&item.parent, item.name.to_uppercase()), &item.id) {
            // Neither entry can safely own a case-insensitive path.
            skipped.extend([other, &item.id]);
        }
    }
    'entries: for item in &items {
        if skipped.contains(&item.id) {
            continue;
        }
        let mut parts = vec![&item.name];
        let mut p = &item.parent;
        while p != "root" {
            if skipped.contains(p) {
                continue 'entries;
            }
            let parent = by_id.get(p).context("Missing parent")?;
            ensure!(
                parent.kind == "folder" && parts.len() < items.len() && parts.len() < 256,
                "Invalid folder hierarchy"
            );
            parts.push(&parent.name);
            p = &parent.parent;
        }
        let mut path = root.to_owned();
        path.extend(parts.into_iter().rev());
        paths.insert(path, item.clone());
    }
    Ok(paths)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn item(id: &str, parent: &str, name: &str) -> Item {
        Item {
            id: id.into(),
            parent: parent.into(),
            name: name.into(),
            version: "v1".into(),
            kind: "folder".into(),
            size: 0,
        }
    }
    #[test]
    fn accepts_own_creation_receipt_and_rejects_a_foreign_note() {
        let mut pending = item("intent", "root", "A.md");
        pending.kind = "note".into();
        pending.version.clear();
        let mut written = pending.clone();
        written.id = "server".into();
        written.version = "1".into();
        assert!(creation_matches(&pending, &written));
        assert!(creation_matches(&written, &written));
        let mut other = written.clone();
        other.id = "another".into();
        assert!(!creation_matches(&other, &written));
        other.name = "B.md".into();
        assert!(!creation_matches(&pending, &other));
    }
    #[test]
    fn accepts_visible_notes_and_attachments() {
        for name in [
            "~$doc.md",
            ".hidden.md",
            "name.tmp",
            "nul.md",
            "report.md:extra",
            "doc.part",
        ] {
            assert!(upload_name(Path::new(name)).is_none());
        }
        assert_eq!(upload_name(Path::new("Photo.png")), Some("Photo.png"));
        assert_eq!(upload_name(Path::new("Report.md")), Some("Report.md"));
    }
    #[test]
    fn rejects_escape_and_devices() {
        assert!(component("COM10.txt"));
        assert!(component("LPT4 notes.md"));
        for name in [
            "",
            "a/b",
            "a\\b",
            "..",
            "a.",
            "x ",
            "x:alternate",
            "COM1.txt",
            "lpt²",
            "NUL",
            "C:",
        ] {
            assert!(!component(name), "{name}");
        }
    }
    #[test]
    fn refresh_only_reconciles_new_or_changed_entries() {
        let root = Path::new("drive");
        let a = item("a", "root", "a");
        let initial = index(root, vec![a.clone()]).unwrap();
        let mut next = index(root, vec![a, item("b", "root", "b")]).unwrap();
        assert_eq!(changed(&initial, &next), vec![root.join("b")]);
        next.get_mut(&root.join("a")).unwrap().version = "v2".into();
        assert_eq!(
            changed(&initial, &next),
            vec![root.join("a"), root.join("b")]
        );
        assert!(changed(&next, &next).is_empty());
    }

    #[test]
    fn validates_tree_before_publication() {
        let root = Path::new("files");
        let folder = item("1", "root", "Notes");
        let child = item("2", "1", "A.md");
        let paths = index(root, vec![child.clone(), folder.clone()]).unwrap();
        assert_eq!(paths[&root.join("Notes/A.md")].id, "2");
        assert!(index(root, vec![child.clone()]).is_err());
        assert!(index(root, vec![child.clone(), item("1", "2", "Notes")]).is_err());
        assert_eq!(
            index(root, vec![child, folder, item("3", "1", "a.md")])
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn unsupported_folder_skips_only_its_subtree() {
        let root = Path::new("files");
        let items = vec![
            item("1", "root", "CON"),
            item("2", "1", "valid"),
            item("3", "2", "grandchild"),
            item("4", "root", "ordinary"),
        ];
        let paths = index(root, items).unwrap();
        assert_eq!(paths.len(), 1);
        assert_eq!(paths[&root.join("ordinary")].id, "4");
    }
}
