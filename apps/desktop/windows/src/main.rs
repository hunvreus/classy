#[cfg(windows)]
mod native;
#[cfg(any(windows, test))]
mod tree;
#[cfg(windows)]
fn main() -> anyhow::Result<()> {
    native::run()
}

#[cfg(not(windows))]
fn main() {
    panic!("Classy Drive requires Windows Cloud Files")
}
