fn main() {
    println!("cargo:rerun-if-changed=capabilities");
    println!("cargo:rerun-if-env-changed=CARGO_FEATURE_LICENSED");
    let attributes = if std::env::var_os("CARGO_FEATURE_LICENSED").is_some() {
        tauri_build::Attributes::new()
    } else {
        // Optional updater plugins are absent from unlocked source builds.
        tauri_build::Attributes::new().capabilities_path_pattern("./capabilities/default.json")
    };
    tauri_build::try_build(attributes).expect("failed to build desktop context");
}
