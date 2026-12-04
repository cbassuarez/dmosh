//! dmosh native engine — AVI frame surgery + ffmpeg orchestration. Shared by the
//! Tauri desktop app (and usable from any Rust front-end / CLI).

pub mod avi;
pub mod mosh;
pub mod ops;

pub use mosh::{mosh, mosh_job, EffectMask, Job, CANCELLED, FrameInterval, MaskPoint, MoshOptions, Progress, Trim};
