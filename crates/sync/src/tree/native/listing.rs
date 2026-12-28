use super::*;
use std::collections::{HashMap, HashSet};

pub(super) fn flatten(tree: Manifest) -> Result<Vec<Item>> {
    let mut items = vec![];
    let mut dirs = HashMap::from([(Vec::new(), "root".to_owned())]);
    let mut names = HashSet::new();
    let mut seen = HashSet::from(["root".to_owned()]);
    let mut add = |id: String,
                   parent: String,
                   name: String,
                   kind: &str,
                   size: u64,
                   version: String|
     -> Result<()> {
        ensure!(valid_id(&id) && seen.insert(id.clone()), "Invalid Drive ID");
        // Project names into a portable namespace without changing the raw
        // parent path used for lookup or the IDs used for publication.
        let mut name = name
            .trim_end_matches(['.', ' '])
            .replace(|c: char| c.is_control() || r#"/\:*?"<>|"#.contains(c), "_");
        let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
        if name.is_empty()
            || matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (stem.len() == 4
                && stem.ends_with(|c: char| c.is_ascii_digit())
                && (stem.starts_with("COM") || stem.starts_with("LPT")))
        {
            name.insert(0, '_');
        }
        let mut label = name.clone();
        let mut i = 2;
        while !names.insert((parent.clone(), label.to_lowercase())) {
            label = match name.rsplit_once('.') {
                Some((stem, ext)) => format!("{stem} ({i}).{ext}"),
                None => format!("{name} ({i})"),
            };
            i += 1;
        }
        items.push(Item {
            id,
            parent,
            name: label,
            kind: kind.into(),
            size,
            version,
        });
        Ok(())
    };
    let mut folders = tree.directories;
    folders.sort_by(|a, b| {
        a.parents
            .len()
            .cmp(&b.parents.len())
            .then_with(|| a.id.cmp(&b.id))
    });
    for mut d in folders {
        if let Some(name) = d.parents.pop() {
            let id = d.id.context("Missing folder")?;
            let parent = dirs.get(&d.parents).context("Unknown parent")?.clone();
            add(id.clone(), parent, name.clone(), "folder", 0, id.clone())?;
            d.parents.push(name);
            ensure!(
                dirs.insert(d.parents, id).is_none(),
                "Ambiguous Drive folder"
            );
        }
    }
    let mut notes = tree.files;
    notes.sort_by(|a, b| a.id.cmp(&b.id));
    for n in notes {
        add(
            n.id,
            dirs.get(&n.parents).context("Unknown parent")?.clone(),
            n.name,
            "note",
            n.size,
            n.updated,
        )?;
    }
    let mut assets = tree.media;
    assets.sort_by(|a, b| a.id.cmp(&b.id));
    for a in assets {
        add(
            a.id,
            dirs.get(&a.parents).context("Unknown parent")?.clone(),
            a.name,
            "file",
            a.size,
            a.revision.to_string(),
        )?;
    }
    Ok(items)
}
