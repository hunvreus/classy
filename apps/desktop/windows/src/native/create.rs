use super::*;
use cloud_filter::placeholder::ConvertOptions;
use std::{
    collections::{BTreeMap, BTreeSet},
    os::windows::io::AsRawHandle,
};
use windows_sys::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_REPARSE_POINT,
    FILE_ATTRIBUTE_SYSTEM, FILE_ATTRIBUTE_TEMPORARY, FILE_FLAG_OPEN_REPARSE_POINT,
    GetFileInformationByHandle,
};

#[derive(serde::Deserialize, serde::Serialize)]
pub(super) struct Intent {
    creation: String,
    parent: String,
}

pub(super) fn discover(
    root: &Path,
    paths: &BTreeMap<PathBuf, Item>,
    dirty: &mut BTreeSet<PathBuf>,
) -> Result<()> {
    let folders = paths
        .iter()
        .filter(|(_, v)| v.kind == "folder")
        .map(|(p, _)| p.as_path());
    for dir in std::iter::once(root).chain(folders) {
        if !dir.try_exists()? {
            continue;
        }
        verified_path(root, dir)?;
        for entry in dir.read_dir()? {
            let path = entry?.path();
            if !paths.contains_key(&path) && crate::tree::upload_name(&path).is_some() {
                dirty.insert(path);
            }
        }
    }
    Ok(())
}

// New notes stay fully resident. The dirty placeholder carries its durable ID
// through offline retries and restarts, including a lost server response.
pub(super) fn start(root: &Path, path: &Path, paths: &BTreeMap<PathBuf, Item>) -> Result<Item> {
    let name = crate::tree::upload_name(path).context("Invalid upload name")?;
    let dir = path.parent().context("Missing folder")?;
    let parent = if dir == root {
        "root"
    } else {
        let folder = paths
            .get(dir)
            .filter(|item| item.kind == "folder")
            .context("Unknown folder")?;
        let info = Placeholder::open(dir)?
            .info()?
            .context("Untracked parent")?;
        let identity: Identity = serde_json::from_slice(info.blob())?;
        ensure!(identity.id == folder.id, "Folder identity changed");
        &folder.id
    };
    verified_path(root, path)?;
    let file = File::options()
        .read(true)
        .write(true)
        .share_mode(0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let mut attrs = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file is open through the call and attrs points to writable storage.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut attrs) } == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    ensure!(
        attrs.nNumberOfLinks == 1
            && attrs.dwFileAttributes
                & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM | FILE_ATTRIBUTE_TEMPORARY)
                == 0,
        "Skipped protected entry"
    );
    let mut placeholder = Placeholder::from(file);
    let intent = if let Some(info) = placeholder.info()? {
        let intent: Intent =
            serde_json::from_slice(info.blob()).context("Retained stale placeholder")?;
        ensure!(intent.parent == parent, "Folder changed");
        intent
    } else {
        ensure!(
            attrs.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT == 0,
            "Skipped reparse point"
        );
        let mut file = File::try_from(placeholder)?;
        if name.to_ascii_lowercase().ends_with(".md") {
            ensure!(file.metadata()?.len() <= 512000, "Note too large");
            let mut text = String::new();
            file.read_to_string(&mut text)?;
            ensure!(
                text.encode_utf16().count() <= 128000 && !text.contains('\0'),
                "Unsupported Markdown"
            );
        }
        let intent = Intent {
            creation: uuid::Uuid::new_v4().to_string(),
            parent: parent.to_owned(),
        };
        let bytes = serde_json::to_vec(&intent)?;
        ensure!(bytes.len() <= 4096, "Invalid intent");
        placeholder = Placeholder::from(file);
        placeholder.convert_to_placeholder(ConvertOptions::default().blob(bytes), None)?;
        intent
    };
    Ok(Item {
        id: intent.creation,
        parent: intent.parent,
        kind: if name.to_ascii_lowercase().ends_with(".md") {
            "note"
        } else {
            "file"
        }
        .into(),
        version: String::new(),
        name: name.into(),
        size: 0,
    })
}

impl Intent {
    pub(super) fn request(&self, item: &Item, snapshot: &Path) -> Result<Value> {
        ensure!(
            item.parent == self.parent && matches!(item.kind.as_str(), "note" | "file"),
            "Creation path occupied"
        );
        Ok(
            json!({"op":"create","id": self.creation,"parent":self.parent,"name": item.name,"path":snapshot}),
        )
    }
}
