use std::{env, process::Command};

fn main() {
    println!("cargo:rerun-if-env-changed=CLASSY_DEFAULT_SERVER");
    for path in [
        "../hosts",
        "ui",
        "../../web/src",
        "../../../public/assets/icon-192.png",
        "../../../public/assets/logo.svg",
    ] {
        println!("cargo:rerun-if-changed={path}");
    }
    assert!(
        Command::new("node")
            .args(["../hosts/build.mjs", "dist", "editor"])
            .status()
            .expect("Node.js is required for the Editor UI")
            .success()
    );

    let manifest = tauri_build::AppManifest::new()
        .commands(&["desktop", "settings", "hosts", "controls", "files"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest)).unwrap();
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        finder();
    }
}

// The signed File Provider is the only Swift library linked into the Editor.
fn finder() {
    println!("cargo:rerun-if-changed=../macos/provider");
    let out = env::var("OUT_DIR").unwrap();
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        _ => panic!("Unknown Mac architecture"),
    };
    assert!(
        Command::new("bash")
            .args(["../macos/provider/host.sh", &out, arch])
            .status()
            .unwrap()
            .success()
    );
    let sdk = Command::new("xcode-select").arg("-p").output().unwrap();
    println!("cargo:rustc-link-search=native={out}");
    println!(
        "cargo:rustc-link-search=native={}/Toolchains/XcodeDefault.xctoolchain/usr/lib/swift/macosx",
        String::from_utf8(sdk.stdout).unwrap().trim()
    );
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    println!("cargo:rustc-link-lib=static=classy_host");
    for name in ["AppKit", "FileProvider", "Security"] {
        println!("cargo:rustc-link-lib=framework={name}");
    }
}
