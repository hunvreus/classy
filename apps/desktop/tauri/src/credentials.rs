use anyhow::Result;

// Only Drive registrations require a persistent secret. Editor sessions stay in the webview.
#[cfg(not(feature = "smoke"))]
mod store {
    use super::*;

    fn entry(id: &str) -> Result<keyring::Entry> {
        Ok(keyring::Entry::new("app.classy.desktop.sync", id)?)
    }

    pub fn save(id: &str, value: &str) -> Result<()> {
        Ok(entry(id)?.set_password(value)?)
    }

    pub fn forget(id: &str) -> Result<()> {
        match entry(id)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(error.into()),
        }
    }

    pub fn read(id: &str) -> Result<Vec<u8>> {
        Ok(entry(id)?.get_secret()?)
    }
}

#[cfg(feature = "smoke")]
mod store {
    use super::*;
    use keyring as _; // Smoke tests never access the system credential store.
    use std::{
        collections::HashMap,
        sync::{LazyLock, Mutex},
    };

    static ITEMS: LazyLock<Mutex<HashMap<String, Vec<u8>>>> = LazyLock::new(Default::default);
    pub fn save(id: &str, value: &str) -> Result<()> {
        ITEMS
            .lock()
            .unwrap()
            .insert(id.to_owned(), value.as_bytes().to_vec());
        Ok(())
    }
    pub fn forget(id: &str) -> Result<()> {
        ITEMS.lock().unwrap().remove(id);
        Ok(())
    }
    pub fn read(id: &str) -> Result<Vec<u8>> {
        ITEMS
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("Unknown test device"))
    }
}
pub use store::*;
