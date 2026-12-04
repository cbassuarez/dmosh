//! Rebuild the Dock's flower corruption with the same codec engine as exports.
use dmosh_core::{mosh, MoshOptions};
use std::path::PathBuf;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args().collect();
    if args.len() != 3 {
        return Err("usage: dock_flower <clean-motion.mp4> <result.mp4>".into());
    }
    let options = MoshOptions {
        effect: "shuffle".into(),
        intensity: 0.65,
        compression: None,
        motion_black_background: false,
        max_dimension: 512,
        keep_audio: false,
        seed: 0x6d6f_7368,
        range: None,
        frame_range: None,
        trim_to_frame_range: false,
        mask: None,
        comparison: false,
        trim: None,
        drop_i: true,
        drop_p: false,
        repeat: None,
    };
    let output = mosh(&[PathBuf::from(&args[1])], &options, &|_, _| {})?;
    std::fs::copy(&output, &args[2])?;
    if let Some(directory) = output.parent() {
        let _ = std::fs::remove_dir_all(directory);
    }
    Ok(())
}
