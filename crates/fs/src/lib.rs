//! Filesystem checks shared by Classy Editor and the sync helper.
use std::{
    fs::{self, File, Metadata},
    io,
    path::Path,
};

#[cfg(windows)]
use windows_sys::Win32::Storage::FileSystem::*;

/// Volume and file index. An index alone can repeat across mounted volumes.
pub type Id = (u64, u64);

pub struct Info {
    pub id: Id,
    pub links: u64,
}

pub fn plain(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return false;
        }
    }
    meta.is_file() || meta.is_dir()
}

pub fn visible(path: &Path, meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes()
            & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM | FILE_ATTRIBUTE_TEMPORARY)
            != 0
        {
            return false;
        }
    }
    plain(meta)
        && path
            .file_name()
            .is_some_and(|s| !s.as_encoded_bytes().starts_with(b"."))
}

#[cfg(unix)]
fn unix_info(meta: &Metadata) -> Info {
    use std::os::unix::fs::MetadataExt;
    Info {
        id: (meta.dev(), meta.ino()),
        links: meta.nlink(),
    }
}

#[cfg(windows)]
fn windows_info(file: &File) -> io::Result<Info> {
    use std::os::windows::io::AsRawHandle;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: The handle stays open through the call and info points to writable storage.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::Error::other("Unexpected reparse point"));
    }
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    Ok(Info {
        id: (u64::from(info.dwVolumeSerialNumber), index),
        links: u64::from(info.nNumberOfLinks),
    })
}

pub fn inspect(path: &Path) -> io::Result<Info> {
    #[cfg(unix)]
    {
        let meta = path.symlink_metadata()?;
        if !plain(&meta) {
            return Err(io::Error::other("Expected a regular file or directory"));
        }
        Ok(unix_info(&meta))
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let file = File::options()
            .access_mode(FILE_READ_ATTRIBUTES)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        windows_info(&file)
    }
}

pub fn folder_id(path: &Path) -> io::Result<Id> {
    if !path.symlink_metadata()?.is_dir() {
        return Err(io::Error::other("Expected a directory"));
    }
    Ok(inspect(path)?.id)
}

/// Inspect the open file itself so a replacement after enumeration cannot turn into a link read.
pub fn open_regular(path: &Path) -> io::Result<(File, Info)> {
    let mut options = File::options();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || !plain(&meta) {
        return Err(io::Error::other("Expected a regular file"));
    }
    #[cfg(unix)]
    let info = unix_info(&meta);
    #[cfg(windows)]
    let info = windows_info(&file)?;
    Ok((file, info))
}

pub fn mkdir(path: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.recursive(true).create(path)
}

pub fn valid_component(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.contains(['/', '\\', ':', '\0'])
        && (!cfg!(windows) || windows_component(name))
}

pub fn windows_component(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    !name.is_empty()
        && name.encode_utf16().count() <= 255
        && !name.ends_with(['.', ' '])
        && !name
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        && !matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
        && !["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(prefix).is_some_and(|suffix| {
                suffix.chars().count() == 1 && "0123456789¹²³".contains(suffix)
            })
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_folder_at_same_path_has_different_identity() -> io::Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("folder");
        mkdir(&root)?;
        let original = folder_id(&root)?;
        fs::rename(&root, tmp.path().join("moved"))?;
        mkdir(&root)?;
        assert_ne!(folder_id(&root)?, original);
        Ok(())
    }

    #[test]
    fn recognizes_hard_links_and_hidden_files() -> io::Result<()> {
        let tmp = tempfile::tempdir()?;
        let file = tmp.path().join("a.md");
        let link = tmp.path().join(".b.md");
        fs::write(&file, "test")?;
        fs::hard_link(&file, &link)?;
        let (_, info) = open_regular(&file)?;
        assert_eq!(info.id, inspect(&link)?.id);
        assert_eq!(info.links, 2);
        assert!(!visible(&link, &link.metadata()?));
        Ok(())
    }
}
