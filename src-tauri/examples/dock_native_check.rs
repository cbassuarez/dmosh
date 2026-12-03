//! Native AppKit acceptance without changing the user's profile or OS settings.
//! DMOSH_DOCK_CAPTURE_DIR must name a fresh existing /private/tmp directory.
//! Run with TAURI_CONFIG={"identifier":"art.dmosh.dock-proof","app":{"windows":[]}}.
#[path = "../src/dock_icon.rs"]
mod dock_icon;

fn main() {
    assert!(std::env::var_os("DMOSH_DOCK_CAPTURE_DIR").is_some());
    tauri::Builder::default()
        .setup(|app| {
            dock_icon::install(app.handle());
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                // Rapid requests deliberately exercise coalescing while a
                // native callback owns the frame queue.
                std::thread::sleep(std::time::Duration::from_millis(250));
                for _ in 0..8 {
                    dock_icon::replay(&handle);
                }
                std::thread::sleep(std::time::Duration::from_secs(5));
                handle.exit(0);
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("native Dock acceptance application")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                dock_icon::shutdown(app);
            }
        });
}
