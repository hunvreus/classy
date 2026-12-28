fn main() -> anyhow::Result<()> {
    match classy_sync::run() {
        Err(error) if classy_sync::needs_attention(&error) => {
            eprintln!("Error: {error}");
            std::process::exit(65);
        }
        result => result,
    }
}
