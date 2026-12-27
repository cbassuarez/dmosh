//! Native datamosh orchestration: ffmpeg transcode → frame surgery → re-encode.
//! Mirrors `src/mosh/datamosh.ts` but shells out to a native ffmpeg (no wasm
//! ceiling, multithreaded, libx264 — we distribute directly, so GPL is fine).

use std::cell::RefCell;
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::io::{BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde::Deserialize;

use crate::avi::{parse_avi, write_avi, Chunk};
use crate::ops::{
    apply_windowed, bloom, bloom_burst, reverse, shuffle, sort_by_motion, stutter, transition,
    DropTargets,
};

mod section;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoshOptions {
    pub effect: String,
    #[serde(default = "default_intensity")]
    pub intensity: f32,
    /// MPEG-4 qscale4..9, independent of the effect amount. None preserves the
    /// original amount-linked encoding used by legacy API callers.
    #[serde(default)]
    pub compression: Option<f32>,
    /// Grade signed Motion lens differences against black.
    #[serde(default)]
    pub motion_black_background: bool,
    #[serde(default = "default_max_dim")]
    pub max_dimension: u32,
    #[serde(default)]
    pub keep_audio: bool,
    #[serde(default = "default_seed")]
    pub seed: u32,
    #[serde(default)]
    pub range: Option<(f32, f32)>,
    /// Exact source frame interval, before any duplication or reordering.
    #[serde(default)]
    pub frame_range: Option<FrameInterval>,
    /// Export only the source frames within the exact interval, before inversion.
    #[serde(default)]
    pub trim_to_frame_range: bool,
    /// Decoded-image selection; absent preserves the existing codec path.
    #[serde(default)]
    pub mask: Option<EffectMask>,
    /// Also encode a session-only, provenance-aligned clean comparison stream.
    #[serde(default)]
    pub comparison: bool,
    /// Source seconds selected before applying the effect. Independent of range.
    #[serde(default)]
    pub trim: Option<Trim>,
    #[serde(default = "default_true")]
    pub drop_i: bool,
    #[serde(default)]
    pub drop_p: bool,
    #[serde(default)]
    pub repeat: Option<u32>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct FrameInterval {
    #[serde(rename = "in")]
    pub start: usize,
    pub out: usize,
    #[serde(default)]
    pub invert: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct MaskPoint {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum EffectMask {
    Rectangle {
        points: Vec<MaskPoint>,
        #[serde(default)]
        invert: bool,
    },
    Ellipse {
        points: Vec<MaskPoint>,
        #[serde(default)]
        invert: bool,
    },
    Polygon {
        points: Vec<MaskPoint>,
        #[serde(default)]
        invert: bool,
    },
    Subject {
        width: usize,
        height: usize,
        frames: Vec<String>,
        #[serde(default, rename = "uncertainFrames")]
        uncertain_frames: Vec<usize>,
        #[serde(default, rename = "clearedFrames")]
        cleared_frames: Vec<usize>,
        #[serde(default)]
        invert: bool,
    },
}

fn validate_frame_interval(interval: Option<&FrameInterval>, count: usize) -> Result<(), String> {
    if let Some(interval) = interval {
        if interval.start >= interval.out || interval.out > count {
            return Err(format!(
                "choose effect frames within 0–{count}; Out must follow In"
            ));
        }
    }
    Ok(())
}

fn validate_mask(mask: Option<&EffectMask>, count: usize) -> Result<(), String> {
    let Some(mask) = mask else { return Ok(()) };
    let points = match mask {
        EffectMask::Subject {
            width,
            height,
            frames,
            ..
        } => {
            if *width == 0
                || *height == 0
                || width
                    .checked_mul(*height)
                    .is_none_or(|size| size > 1024 * 1024)
                || frames.len() != count
            {
                return Err(
                    "the subject mask does not match this source section; track it again".into(),
                );
            }
            return Ok(());
        }
        EffectMask::Rectangle { points, .. } | EffectMask::Ellipse { points, .. } => {
            if points.len() != 2 {
                return Err("draw two corners for the mask".into());
            }
            points
        }
        EffectMask::Polygon { points, .. } => {
            if !points.is_empty() && points.len() < 3 {
                return Err("a polygon needs at least three points".into());
            }
            points
        }
    };
    if points.iter().any(|p| {
        !p.x.is_finite()
            || !p.y.is_finite()
            || !(0.0..=1.0).contains(&p.x)
            || !(0.0..=1.0).contains(&p.y)
    }) {
        return Err("mask points must be inside the source image".into());
    }
    Ok(())
}

fn decode_mask_frame(encoded: &str, expected: usize) -> Result<Vec<u8>, String> {
    let mut result = Vec::with_capacity(expected);
    let mut buffer = 0u32;
    let mut bits = 0u32;
    let mut padding = 0usize;
    let mut symbols = 0usize;
    for byte in encoded.bytes().filter(|b| !b.is_ascii_whitespace()) {
        if byte == b'=' {
            padding += 1;
            if padding > 2 {
                return Err("a tracked mask frame has invalid base64 padding".into());
            }
            continue;
        }
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err("a tracked mask frame is damaged; track the subject again".into()),
        };
        if padding > 0 {
            return Err("a tracked mask frame is damaged; track the subject again".into());
        }
        symbols += 1;
        buffer = (buffer << 6) | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            result.push((buffer >> bits) as u8);
            if result.len() > expected {
                return Err("a tracked mask frame has the wrong size".into());
            }
        }
    }
    if result.len() != expected
        || bits == 6
        || (padding > 0 && (symbols + padding) % 4 != 0)
        || (bits > 0 && buffer & ((1 << bits) - 1) != 0)
    {
        return Err("a tracked mask frame is missing or damaged; track the subject again".into());
    }
    Ok(result)
}

fn in_polygon(x: f64, y: f64, points: &[MaskPoint]) -> bool {
    let mut inside = false;
    let Some(mut previous) = points.last() else {
        return false;
    };
    for point in points {
        if (point.y > y) != (previous.y > y)
            && x < (previous.x - point.x) * (y - point.y) / (previous.y - point.y) + point.x
        {
            inside = !inside;
        }
        previous = point;
    }
    inside
}

fn rasterize_mask(
    mask: Option<&EffectMask>,
    width: usize,
    height: usize,
    frame: usize,
) -> Result<Vec<u8>, String> {
    let Some(mask) = mask else {
        return Ok(vec![255; width * height]);
    };
    if let EffectMask::Subject {
        uncertain_frames,
        cleared_frames,
        ..
    } = mask
    {
        // A failed track/manual clear is a full clean-frame override, including
        // when the ordinary subject mask is inverted.
        if uncertain_frames.contains(&frame) || cleared_frames.contains(&frame) {
            return Ok(vec![0; width * height]);
        }
    }
    let invert = match mask {
        EffectMask::Rectangle { invert, .. }
        | EffectMask::Ellipse { invert, .. }
        | EffectMask::Polygon { invert, .. }
        | EffectMask::Subject { invert, .. } => *invert,
    };
    let subject = if let EffectMask::Subject {
        width,
        height,
        frames,
        ..
    } = mask
    {
        Some(decode_mask_frame(
            frames.get(frame).ok_or("a tracked mask frame is missing")?,
            width * height,
        )?)
    } else {
        None
    };
    let mut pixels = vec![0; width * height];
    for y in 0..height {
        for x in 0..width {
            let u = (x as f64 + 0.5) / width as f64;
            let v = (y as f64 + 0.5) / height as f64;
            let alpha = match mask {
                EffectMask::Subject { width, height, .. } => {
                    let sx = ((u * *width as f64).floor() as usize).min(width - 1);
                    let sy = ((v * *height as f64).floor() as usize).min(height - 1);
                    subject.as_ref().unwrap()[sy * width + sx]
                }
                EffectMask::Polygon { points, .. } => {
                    if in_polygon(u, v, points) {
                        255
                    } else {
                        0
                    }
                }
                EffectMask::Rectangle { points, .. } | EffectMask::Ellipse { points, .. } => {
                    let left = points[0].x.min(points[1].x);
                    let right = points[0].x.max(points[1].x);
                    let top = points[0].y.min(points[1].y);
                    let bottom = points[0].y.max(points[1].y);
                    let inside = if matches!(mask, EffectMask::Rectangle { .. }) {
                        u >= left && u < right && v >= top && v < bottom
                    } else {
                        right > left
                            && bottom > top
                            && ((u - (left + right) / 2.0) / ((right - left) / 2.0)).powi(2)
                                + ((v - (top + bottom) / 2.0) / ((bottom - top) / 2.0)).powi(2)
                                <= 1.0
                    };
                    if inside {
                        255
                    } else {
                        0
                    }
                }
            };
            pixels[y * width + x] = if invert { 255 - alpha } else { alpha };
        }
    }
    Ok(pixels)
}

fn transform_frame_runs(chunks: &[Chunk], opts: &MoshOptions) -> Vec<Chunk> {
    let Some(interval) = &opts.frame_range else {
        return apply_windowed(
            |run| apply_single(&opts.effect, run, opts),
            chunks,
            opts.range,
        );
    };
    let before = &chunks[..interval.start];
    let selected = &chunks[interval.start..interval.out];
    let after = &chunks[interval.out..];
    if opts.trim_to_frame_range {
        // A selected P-frame can depend on any earlier frame. Keep this prefix
        // for decoder pre-roll and discard it before compositing the export.
        let mut out = before.to_vec();
        out.extend(if interval.invert {
            selected.to_vec()
        } else {
            apply_single(&opts.effect, selected, opts)
        });
        return out;
    }
    let mut out = if interval.invert && !before.is_empty() {
        apply_single(&opts.effect, before, opts)
    } else {
        before.to_vec()
    };
    out.extend(if interval.invert {
        selected.to_vec()
    } else {
        apply_single(&opts.effect, selected, opts)
    });
    out.extend(if interval.invert && !after.is_empty() {
        apply_single(&opts.effect, after, opts)
    } else {
        after.to_vec()
    });
    out
}

fn frame_is_affected(
    index: usize,
    count: usize,
    interval: Option<&FrameInterval>,
    legacy_range: Option<(f32, f32)>,
) -> bool {
    if let Some(interval) = interval {
        let inside = index >= interval.start && index < interval.out;
        return if interval.invert { !inside } else { inside };
    }
    match legacy_range {
        Some((start, end)) => {
            index >= ((start * count as f32).round() as usize).min(count)
                && index < ((end * count as f32).round() as usize).min(count)
        }
        None => true,
    }
}

fn output_origins(original: &[Chunk], output: &[Chunk]) -> Result<Vec<usize>, String> {
    let mut identities = HashMap::new();
    for (index, chunk) in original.iter().enumerate() {
        if chunk.data.is_empty()
            || identities
                .insert(chunk.data.as_ptr() as usize, index)
                .is_some()
        {
            return Err("source frames do not have unique provenance".into());
        }
    }
    output
        .iter()
        .map(|chunk| {
            identities
                .get(&(chunk.data.as_ptr() as usize))
                .copied()
                .ok_or_else(|| "an output frame has no source provenance".into())
        })
        .collect()
}

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Trim {
    pub start: f64,
    pub end: f64,
}

impl Trim {
    fn validate(self) -> Result<Self, String> {
        if !self.start.is_finite()
            || !self.end.is_finite()
            || self.start < 0.0
            || self.end <= self.start
        {
            return Err("choose a valid source section (Out must follow In)".into());
        }
        Ok(self)
    }
}

fn default_intensity() -> f32 {
    0.7
}
fn default_max_dim() -> u32 {
    1280
}
fn default_seed() -> u32 {
    0x6d6f_7368
}
fn default_true() -> bool {
    true
}

fn clamp01(x: f32) -> f32 {
    x.max(0.0).min(1.0)
}

fn motion_frame_offset(intensity: f32) -> u32 {
    1 + (clamp01(intensity) * 11.0).round() as u32
}
fn gop_for(effect: &str) -> u32 {
    if effect == "transition" {
        30
    } else {
        9999
    }
}
fn qscale_for(intensity: f32, compression: Option<f32>) -> u32 {
    if let Some(value) = compression {
        return if value.is_finite() {
            value.round().clamp(4.0, 9.0) as u32
        } else {
            8
        };
    }
    4 + (clamp01(intensity) * 5.0).round() as u32
}

/// Progress sink: `(0..1, phase)`.
pub type Progress<'a> = dyn Fn(f32, &str) + 'a;

fn ffmpeg_bin() -> String {
    std::env::var("DMOSH_FFMPEG").unwrap_or_else(|_| "ffmpeg".to_string())
}

/// Error returned when a job's cancel flag stops it. Callers match on it.
pub const CANCELLED: &str = "render cancelled";

/// Per-job controls for an app that runs several renders over one session.
/// `cancel` kills the running ffmpeg and stops before the next step. `cache`
/// is a directory, private to one immutable source file, where the
/// effect-independent transcodes are kept so a new effect reuses them.
#[derive(Clone, Default)]
pub struct Job {
    pub cancel: Arc<AtomicBool>,
    pub cache: Option<PathBuf>,
}

thread_local! {
    static JOB: RefCell<Option<Job>> = const { RefCell::new(None) };
}

fn current_job() -> Option<Job> {
    JOB.with(|job| job.borrow().clone())
}

fn cancelled(job: &Option<Job>) -> bool {
    job.as_ref().is_some_and(|job| job.cancel.load(Ordering::SeqCst))
}

/// `mosh` under a cancellable job with an optional transcode cache.
pub fn mosh_job(
    inputs: &[PathBuf],
    opts: &MoshOptions,
    progress: &Progress,
    job: &Job,
) -> Result<PathBuf, String> {
    struct Reset(Option<Job>);
    impl Drop for Reset {
        fn drop(&mut self) {
            let previous = self.0.take();
            JOB.with(|job| *job.borrow_mut() = previous);
        }
    }
    let _reset = Reset(JOB.with(|current| current.replace(Some(job.clone()))));
    let result = mosh(inputs, opts, progress);
    match result {
        // A step can fail because cancellation killed its process.
        Err(_) if job.cancel.load(Ordering::SeqCst) => Err(CANCELLED.into()),
        other => other,
    }
}

fn ff(args: &[&str]) -> Result<(), String> {
    ff_log(args, "error").map(|_| ())
}

fn ff_log(args: &[&str], level: &str) -> Result<String, String> {
    let job = current_job();
    if cancelled(&job) {
        return Err(CANCELLED.into());
    }
    let bin = ffmpeg_bin();
    let mut child = Command::new(&bin)
        .args(["-hide_banner", "-nostdin", "-loglevel", level, "-y"])
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("could not run ffmpeg ('{bin}'): {e}"))?;
    // Drain stderr concurrently so a verbose log cannot block the process.
    let mut pipe = child.stderr.take().ok_or("could not read ffmpeg output")?;
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = pipe.read_to_end(&mut bytes);
        bytes
    });
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        if cancelled(&job) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = reader.join();
            return Err(CANCELLED.into());
        }
        std::thread::sleep(Duration::from_millis(5));
    };
    let stderr = reader.join().unwrap_or_default();
    let stderr = String::from_utf8_lossy(&stderr);
    if !status.success() {
        let tail = &stderr[stderr.ceil_char_boundary(stderr.len().saturating_sub(600))..];
        return Err(format!("ffmpeg failed: {tail}"));
    }
    Ok(stderr.into_owned())
}

/// Check a staged clip without rendering it. Exclude playlists and cover art,
/// and count decoded frames without duplicating them to fill a time interval.
pub fn check_source(input: &Path) -> Result<(), String> {
    let progress = ff_log(
        &[
            "-xerror", "-nostats", "-progress", "pipe:2",
            "-protocol_whitelist", "file",
            "-format_whitelist",
            "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpeg,mpegts,asf,flv,ogg,mxf,dv,h264,hevc,ivf,av1,obu,yuv4mpegpipe",
            "-i", &input.to_string_lossy(),
            "-map", "0:V:0", "-an", "-fps_mode", "passthrough",
            "-frames:v", "2", "-f", "null", "-",
        ],
        "error",
    )?;
    if !progress.lines().any(|line| line.trim() == "frame=2") {
        return Err("Choose a video with at least two readable frames.".into());
    }
    Ok(())
}

/// A cache file for one effect-independent transcode of one source file.
fn cache_entry(kind: &str, key: &impl Hash) -> Option<PathBuf> {
    let dir = current_job()?.cache?;
    let mut hasher = DefaultHasher::new();
    key.hash(&mut hasher);
    Some(dir.join(format!("{kind}-{:016x}", hasher.finish())))
}

/// Write via a temporary name so an interrupted job never leaves a partial entry.
fn store_cache(path: &Path, bytes: &[u8]) {
    let partial = path.with_extension("partial");
    if std::fs::write(&partial, bytes).is_ok() {
        let _ = std::fs::rename(&partial, path);
    }
}

fn fit_filter(max: u32) -> String {
    format!(
        "scale='if(gte(iw,ih),min({max},iw),-2)':'if(gte(iw,ih),-2,min({max},ih))':flags=bicubic"
    )
}
fn normalize_filter(w: u32, h: u32) -> String {
    format!(
        "scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1"
    )
}

const HDR_TO_SDR_FILTER: &str = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p";
const BT709_ARGS: [&str; 8] = [
    "-color_primaries",
    "bt709",
    "-color_trc",
    "bt709",
    "-colorspace",
    "bt709",
    "-color_range",
    "tv",
];

/// Inspect input stream metadata without decoding a media frame. FFmpeg exits
/// with 1 because this deliberately has no output. Keep only the video stream
/// description, its duration when needed, and whether audio is present.
fn source_streams(input: &Path, need_duration: bool) -> Result<(String, bool, Option<f64>), String> {
    let bin = ffmpeg_bin();
    let mut command = Command::new(&bin);
    if need_duration {
        command.args(["-loglevel", "trace"]);
    }
    let output = command
        .args(["-hide_banner", "-i", &input.to_string_lossy()])
        .output()
        .map_err(|e| format!("could not inspect source video ('{bin}'): {e}"))?;
    let description = String::from_utf8_lossy(&output.stderr);
    let video = description
        .lines()
        .find(|line| line.contains("Stream #") && line.contains("Video:"))
        .map(str::to_owned)
        .ok_or_else(|| "could not read a video stream from this file".to_string())?;
    let audio = description
        .lines()
        .any(|line| line.contains("Stream #") && line.contains("Audio:"));
    let duration = video.split_once("Stream #0:").and_then(|(_, stream)| {
        let index = stream.split(|ch: char| !ch.is_ascii_digit()).next()?;
        let marker = format!("stream {index}: start_time: ");
        description.lines().find_map(|line| {
            let (_, metadata) = line.split_once(&marker)?;
            let (_, duration) = metadata.split_once(" duration: ")?;
            duration.split_whitespace().next()?.parse().ok()
        })
    });
    Ok((video, audio, duration))
}

struct PreparedAvi {
    parsed: crate::avi::ParsedAvi,
    bt709: bool,
    has_audio: bool,
    clock: Option<section::SourceClock>,
}

#[derive(Clone, Copy, Hash)]
enum AviEncoding {
    Mpeg4 { gop: u32, qscale: u32 },
    MotionExtraction {
        offset: u32,
        black_background: bool,
    },
}

fn transcode_to_chunks(
    input: &Path,
    out_avi: &Path,
    vfilter: &str,
    encoding: AviEncoding,
    trim: Option<Trim>,
    exact_frames: bool,
) -> Result<PreparedAvi, String> {
    // Every single-clip effect starts from this same transcode; only the
    // frame surgery afterwards differs. Reuse it across effect changes.
    let trim_key = trim.map(|trim| (trim.start.to_bits(), trim.end.to_bits()));
    let entry = cache_entry("transcode", &(input, trim_key, vfilter, encoding, exact_frames));
    if let Some(entry) = &entry {
        if let (Ok(bytes), Ok(meta)) = (
            std::fs::read(entry.with_extension("avi")),
            std::fs::read_to_string(entry.with_extension("meta")),
        ) {
            let mut lines = meta.splitn(4, '\n');
            let bt709 = lines.next() == Some("1");
            let has_audio = lines.next() == Some("1");
            let duration = lines.next().and_then(|value| value.parse().ok());
            let log = lines.next().unwrap_or("");
            return Ok(PreparedAvi {
                parsed: parse_avi(&bytes)?,
                bt709,
                has_audio,
                clock: exact_frames
                    .then(|| section::SourceClock::from_log(log, duration))
                    .transpose()?,
            });
        }
    }
    let (description, has_audio, duration) = source_streams(input, exact_frames && trim.is_none())?;
    let hdr = description.contains("arib-std-b67") || description.contains("smpte2084");
    // Transform HDR pixels before assigning SDR metadata. Untagged inputs are
    // preserved without guessing a transfer function or labelling them709.
    let filter = if hdr {
        format!("{vfilter},{HDR_TO_SDR_FILTER}")
    } else {
        vfilter.to_owned()
    };
    let filter = if exact_frames {
        format!("showinfo=checksum=0,{},{filter}", section::ORDINAL_CLOCK)
    } else {
        filter
    };
    let mut args = section_input_args(input, trim);
    args.push("-an".into());
    match encoding {
        AviEncoding::Mpeg4 { gop, qscale } => {
            if exact_frames {
                args.extend(["-map".into(), "0:v:0".into()]);
            }
            args.extend([
                "-vf".into(),
                filter,
                "-c:v".into(),
                "mpeg4".into(),
                "-vtag".into(),
                "xvid".into(),
                "-qscale:v".into(),
                qscale.to_string(),
                "-g".into(),
                gop.to_string(),
                "-bf".into(),
                "0".into(),
            ]);
        }
        AviEncoding::MotionExtraction {
            offset,
            black_background,
        } => {
            // Frame zero fills the missing history. The ordinal clock keeps
            // blending in decoded-frame order, even for variable-rate input.
            let mut graph = format!(
                "[0:v:0]{filter},format=yuv420p,split[now][history];\
                 [history]loop=loop={offset}:size=1:start=0,{}[delayed];\
                 [now][delayed]blend=c0_expr='126+(A-B)/2':c1_expr='128+(A-B)/2':c2_expr='128+(A-B)/2':shortest=1[delta]",
                section::ORDINAL_CLOCK,
            );
            let output = if black_background {
                // Share the signed YUV grade with the browser's FFmpeg graph.
                graph.push(';');
                graph.push_str(include_str!("mosh/motion_black.ffgraph").trim());
                "[motion]"
            } else {
                "[delta]"
            };
            args.extend([
                "-filter_complex".into(),
                graph,
                "-map".into(),
                output.into(),
                "-c:v".into(),
                "ffv1".into(),
                "-g".into(),
                "1".into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
        }
    }
    if exact_frames {
        args.extend(section::ORDINAL_ARGS.map(str::to_owned));
    }
    args.push(out_avi.to_string_lossy().into_owned());
    let level = if exact_frames { "info" } else { "error" };
    let log = ff_log(&args.iter().map(String::as_str).collect::<Vec<_>>(), level).map_err(|error| {
        if hdr && error.contains("No such filter") {
            "this ffmpeg build cannot convert HDR footage; use the bundled desktop ffmpeg or convert the source to SDR".into()
        } else { error }
    })?;
    let bytes = std::fs::read(out_avi).map_err(|e| e.to_string())?;
    let bt709 = hdr || description.contains("bt709");
    if let Some(entry) = &entry {
        let duration = duration.map_or(String::new(), |duration| duration.to_string());
        store_cache(&entry.with_extension("avi"), &bytes);
        store_cache(
            &entry.with_extension("meta"),
            format!("{}\n{}\n{duration}\n{log}", u8::from(bt709), u8::from(has_audio)).as_bytes(),
        );
    }
    Ok(PreparedAvi {
        parsed: parse_avi(&bytes)?,
        bt709,
        has_audio,
        clock: exact_frames
            .then(|| section::SourceClock::from_log(&log, duration))
            .transpose()?,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct AviLayout {
    width: usize,
    height: usize,
    rate: u32,
    scale: u32,
}

fn avi_layout(head: &[u8]) -> Result<AviLayout, String> {
    let mut dimensions = None;
    let mut cadence = None;
    let mut offset = 12usize;
    while offset + 12 <= head.len() {
        let id = &head[offset..offset + 4];
        let size = u32::from_le_bytes(head[offset + 4..offset + 8].try_into().unwrap()) as usize;
        if id == b"LIST" {
            offset += 12;
            continue;
        }
        if offset + 8 + size > head.len() {
            return Err("incomplete AVI timing header".into());
        }
        let data = &head[offset + 8..offset + 8 + size];
        let number = |at: usize| u32::from_le_bytes(data[at..at + 4].try_into().unwrap());
        if id == b"avih" && size >= 40 {
            dimensions = Some((number(32) as usize, number(36) as usize));
        }
        if id == b"strh" && size >= 32 && &data[..4] == b"vids" {
            cadence = Some((number(24), number(20)));
        }
        offset += 8 + size + (size & 1);
    }
    match (dimensions, cadence) {
        (Some((width, height)), Some((rate, scale)))
            if width > 0 && height > 0 && rate > 0 && scale > 0 =>
        {
            Ok(AviLayout {
                width,
                height,
                rate,
                scale,
            })
        }
        _ => Err("the prepared video has no usable dimensions or frame cadence".into()),
    }
}

fn transcode_clean(
    input: &Path,
    output: &Path,
    vfilter: &str,
    trim: Option<Trim>,
    exact_frames: bool,
) -> Result<crate::avi::ParsedAvi, String> {
    let trim_key = trim.map(|trim| (trim.start.to_bits(), trim.end.to_bits()));
    let entry = cache_entry("clean", &(input, trim_key, vfilter, exact_frames));
    if let Some(bytes) = entry.as_ref().and_then(|entry| std::fs::read(entry.with_extension("avi")).ok()) {
        return parse_avi(&bytes);
    }
    let (description, _, _) = source_streams(input, false)?;
    let hdr = description.contains("arib-std-b67") || description.contains("smpte2084");
    let filter = if hdr {
        format!("{vfilter},{HDR_TO_SDR_FILTER}")
    } else {
        vfilter.to_owned()
    };
    let filter = if exact_frames {
        format!("{},{filter}", section::ORDINAL_CLOCK)
    } else {
        filter
    };
    let mut args = section_input_args(input, trim);
    args.extend([
        "-map".into(),
        "0:v:0".into(),
        "-an".into(),
        "-vf".into(),
        filter,
        "-c:v".into(),
        "ffv1".into(),
        "-g".into(),
        "1".into(),
        "-pix_fmt".into(),
        "yuv420p".into(),
    ]);
    if exact_frames {
        args.extend(section::ORDINAL_ARGS.map(str::to_owned));
    }
    args.push(output.to_string_lossy().into_owned());
    ff(&args.iter().map(String::as_str).collect::<Vec<_>>())?;
    let bytes = std::fs::read(output).map_err(|error| error.to_string())?;
    if let Some(entry) = &entry {
        store_cache(&entry.with_extension("avi"), &bytes);
    }
    parse_avi(&bytes)
}

struct SelectionInputs {
    clean: PathBuf,
    alpha: PathBuf,
    layout: AviLayout,
    count: usize,
    preroll: usize,
    clock: Option<section::OutputClock>,
}

fn prepare_selection(
    source: &Path,
    dir: &Path,
    prepared: &PreparedAvi,
    output: &[Chunk],
    opts: &MoshOptions,
    interval: Option<&FrameInterval>,
    trim: Option<Trim>,
) -> Result<SelectionInputs, String> {
    let original = &prepared.parsed;
    let layout = avi_layout(&original.head)?;
    let clean = transcode_clean(
        source,
        &dir.join("clean-source.avi"),
        &fit_filter(opts.max_dimension),
        trim,
        prepared.clock.is_some(),
    )?;
    let clean_layout = avi_layout(&clean.head)?;
    if clean.chunks.len() != original.chunks.len()
        || clean_layout.width != layout.width
        || clean_layout.height != layout.height
        || u64::from(clean_layout.rate) * u64::from(layout.scale)
            != u64::from(layout.rate) * u64::from(clean_layout.scale)
    {
        return Err(
            "clean and moshed source frames have different counts, dimensions or cadence".into(),
        );
    }
    let preroll = if opts.trim_to_frame_range {
        interval.map_or(0, |interval| interval.start)
    } else {
        0
    };
    let origins = output_origins(&original.chunks, &output[preroll..])?;
    let clock = prepared.clock.as_ref()
        .zip(interval)
        .map(|(clock, interval)| clock.output(dir, &origins, interval, opts.trim_to_frame_range))
        .transpose()?;
    let clean_path = dir.join("clean-output.avi");
    let clean_chunks: Vec<_> = origins
        .iter()
        .map(|&index| clean.chunks[index].clone())
        .collect();
    std::fs::write(&clean_path, write_avi(&clean.head, &clean_chunks))
        .map_err(|error| error.to_string())?;
    let alpha_path = dir.join("selection-mask.raw");
    if interval.is_some() || opts.mask.is_some() {
        let mut alpha =
            BufWriter::new(std::fs::File::create(&alpha_path).map_err(|error| error.to_string())?);
        for index in &origins {
            let pixels = if frame_is_affected(*index, original.chunks.len(), interval, opts.range) {
                rasterize_mask(opts.mask.as_ref(), layout.width, layout.height, *index)?
            } else {
                vec![0; layout.width * layout.height]
            };
            alpha
                .write_all(&pixels)
                .map_err(|error| error.to_string())?;
        }
        alpha.flush().map_err(|error| error.to_string())?;
    }
    Ok(SelectionInputs {
        clean: clean_path,
        alpha: alpha_path,
        layout,
        count: origins.len(),
        preroll,
        clock,
    })
}

fn encode_transition_reference(
    inputs: &[PathBuf],
    dir: &Path,
    a: &crate::avi::ParsedAvi,
    b: &crate::avi::ParsedAvi,
    output: &[Chunk],
    filter: &str,
    bt709: bool,
) -> Result<(), String> {
    let cadence_a = avi_layout(&a.head)?;
    let cadence_b = avi_layout(&b.head)?;
    if u64::from(cadence_a.rate) * u64::from(cadence_b.scale)
        != u64::from(cadence_b.rate) * u64::from(cadence_a.scale)
    {
        // Legacy mixed-cadence MPEG-4 joins can drop decoded B frames. Preserve
        // the existing effect bytes, rather than inventing a mismatched wipe.
        return Ok(());
    }
    let clean_a = transcode_clean(&inputs[0], &dir.join("clean-a.avi"), filter, None, false)?;
    let clean_b = transcode_clean(&inputs[1], &dir.join("clean-b.avi"), filter, None, false)?;
    for (original, clean) in [(a, &clean_a), (b, &clean_b)] {
        let expected = avi_layout(&original.head)?;
        let actual = avi_layout(&clean.head)?;
        if original.chunks.len() != clean.chunks.len()
            || expected.width != actual.width
            || expected.height != actual.height
            || u64::from(expected.rate) * u64::from(actual.scale)
                != u64::from(actual.rate) * u64::from(expected.scale)
        {
            return Err("a transition source has unmatched clean frames or cadence".into());
        }
    }
    let mut originals = a.chunks.clone();
    originals.extend(b.chunks.iter().cloned());
    let origins = output_origins(&originals, output)?;
    let mut clean_frames = clean_a.chunks;
    clean_frames.extend(clean_b.chunks);
    let mapped: Vec<_> = origins
        .into_iter()
        .map(|index| clean_frames[index].clone())
        .collect();
    let clean = dir.join("clean-transition.avi");
    // Existing transitions write every retained B frame at A's AVI cadence.
    // The reference deliberately follows that same output timeline.
    std::fs::write(&clean, write_avi(&clean_a.head, &mapped)).map_err(|error| error.to_string())?;
    encode_to_mp4(
        &clean,
        &dir.join("clean-reference.mp4"),
        false,
        &inputs[0],
        None,
        bt709,
        None,
    )
}

fn encode_selection_to_mp4(
    avi: &Path,
    out: &Path,
    selection: &SelectionInputs,
    keep_audio: bool,
    source: &Path,
    trim: Option<Trim>,
    bt709: bool,
) -> Result<(), String> {
    let video = if keep_audio {
        avi.with_extension("selected.mp4")
    } else {
        out.to_path_buf()
    };
    let color: Vec<String> = if bt709 {
        BT709_ARGS.iter().map(|arg| (*arg).to_owned()).collect()
    } else {
        Vec::new()
    };
    let mut args = color.clone();
    args.extend(["-i".into(), selection.clean.to_string_lossy().into_owned()]);
    args.extend(color.clone());
    let effect_filter = if selection.preroll > 0 {
        format!("trim=start_frame={},setpts=PTS-STARTPTS,format=yuv420p", selection.preroll)
    } else {
        "format=yuv420p".into()
    };
    let selection_filter = format!("[0:v]format=yuv420p[clean];[1:v]{effect_filter}[mosh];[2:v]split=3[my][mu][mv];[mu]scale=iw/2:ih/2:flags=neighbor[cu];[mv]scale=iw/2:ih/2:flags=neighbor[cv];[my][cu][cv]mergeplanes=0x001020:format=yuv420p[alpha];[clean][mosh][alpha]maskedmerge=planes=7[selected]");
    args.extend(["-i".into(), avi.to_string_lossy().into_owned(),
        "-f".into(), "rawvideo".into(), "-pixel_format".into(), "gray".into(),
        "-video_size".into(), format!("{}x{}", selection.layout.width, selection.layout.height),
        "-framerate".into(), format!("{}/{}", selection.layout.rate, selection.layout.scale),
        "-i".into(), selection.alpha.to_string_lossy().into_owned(),
        "-filter_complex".into(), selection_filter,
        "-map".into(), "[selected]".into(), "-frames:v".into(), selection.count.to_string(),
        "-c:v".into(), "libx264".into(), "-crf".into(), "20".into(), "-preset".into(), "veryfast".into(),
        "-pix_fmt".into(), "yuv420p".into(), "-movflags".into(), "+faststart".into(), "-an".into()]);
    args.extend(color);
    if let Some(clock) = &selection.clock {
        args.extend(
            section::video_args(&clock.bitstream_filter.to_string_lossy()).map(str::to_string),
        );
    }
    args.push(video.to_string_lossy().into_owned());
    ff(&args.iter().map(String::as_str).collect::<Vec<_>>())?;
    if keep_audio {
        if let Some(clock) = &selection.clock {
            return clock.mux_audio(&video, source, trim, out);
        }
        let mut audio = vec!["-i".into(), video.to_string_lossy().into_owned()];
        audio.extend(section_input_args(source, trim));
        audio.extend([
            "-map".into(),
            "0:v:0".into(),
            "-map".into(),
            "1:a:0?".into(),
            "-c:v".into(),
            "copy".into(),
            "-c:a".into(),
            "aac".into(),
            "-af".into(),
            "apad".into(),
            "-shortest".into(),
            "-movflags".into(),
            "+faststart".into(),
            out.to_string_lossy().into_owned(),
        ]);
        ff(&audio.iter().map(String::as_str).collect::<Vec<_>>())?;
    }
    Ok(())
}

fn section_input_args(input: &Path, trim: Option<Trim>) -> Vec<String> {
    let mut args = Vec::new();
    if let Some(trim) = trim {
        // Input seeking avoids decoding the entire phone recording. Transcoding
        // retains accurate seek, and using the same window for audio resets it
        // to the beginning of the selected section rather than the original.
        args.extend([
            "-ss".into(),
            trim.start.to_string(),
            "-t".into(),
            (trim.end - trim.start).to_string(),
        ]);
    }
    args.extend(["-i".into(), input.to_string_lossy().into_owned()]);
    args
}

fn encode_to_mp4(
    avi_path: &Path,
    out_path: &Path,
    keep_audio: bool,
    audio_src: &Path,
    trim: Option<Trim>,
    bt709: bool,
    clock: Option<&section::OutputClock>,
) -> Result<(), String> {
    let color_args: &[&str] = if bt709 { &BT709_ARGS } else { &[] };
    let input_name = avi_path.to_string_lossy();
    if keep_audio {
        let video = avi_path.with_extension("v.mp4");
        // AVI drops the color description but retains709 sample values.
        // Restore the known decoder input interpretation too; output tags
        // alone make swscale reinterpret those samples as601 and shift color.
        let mut video_args = color_args.to_vec();
        video_args.extend([
            "-i",
            &input_name,
            "-c:v",
            "libx264",
            "-crf",
            "20",
            "-preset",
            "veryfast",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            "-an",
        ]);
        video_args.extend_from_slice(color_args);
        let video_name = video.to_string_lossy();
        video_args.push(&video_name);
        ff(&video_args)?;
        // `1:a:0?` keeps silent input valid. Pad a shorter audio stream so
        // `-shortest` terminates at the visual result, including duplicated
        // frames. Unexpected mux errors propagate instead of dropping audio.
        let mut args = vec!["-i".into(), video.to_string_lossy().into_owned()];
        args.extend(section_input_args(audio_src, trim));
        args.extend([
            "-map".into(),
            "0:v:0".into(),
            "-map".into(),
            "1:a:0?".into(),
            "-c:v".into(),
            "copy".into(),
            "-c:a".into(),
            "aac".into(),
            "-af".into(),
            "apad".into(),
            "-shortest".into(),
            "-movflags".into(),
            "+faststart".into(),
            out_path.to_string_lossy().into_owned(),
        ]);
        return ff(&args.iter().map(String::as_str).collect::<Vec<_>>());
    }
    let mut args = color_args.to_vec();
    args.extend([
        "-i",
        &input_name,
        "-c:v",
        "libx264",
        "-crf",
        "20",
        "-preset",
        "veryfast",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-an",
    ]);
    args.extend_from_slice(color_args);
    let filter = clock.map(|clock| clock.bitstream_filter.to_string_lossy());
    if let Some(filter) = filter.as_deref() {
        args.extend(section::video_args(filter));
    }
    let output_name = out_path.to_string_lossy();
    args.push(&output_name);
    ff(&args)
}

fn apply_single(effect: &str, chunks: &[Chunk], opts: &MoshOptions) -> Vec<Chunk> {
    match effect {
        "bloom" => bloom(chunks, opts.intensity),
        "bloomBurst" => bloom_burst(chunks, opts.intensity),
        "stutter" => stutter(chunks, opts.intensity, opts.repeat),
        "shuffle" => shuffle(chunks, opts.intensity, opts.seed),
        "sort" => sort_by_motion(chunks),
        "reverse" => reverse(chunks),
        _ => chunks.to_vec(),
    }
}

static WORKDIR_SEQUENCE: AtomicU64 = AtomicU64::new(0);

fn reserve_workdir(nanos: u128) -> Result<PathBuf, String> {
    let sequence = WORKDIR_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "dmosh-{}-{}-{}",
        std::process::id(),
        nanos,
        sequence
    ));
    // Never adopt an existing directory: another job may still own its inputs.
    std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn unique_workdir() -> Result<PathBuf, String> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    reserve_workdir(nanos)
}

/// Datamosh one or two clips with native ffmpeg. Returns the output MP4 path.
pub fn mosh(
    inputs: &[PathBuf],
    opts: &MoshOptions,
    progress: &Progress,
) -> Result<PathBuf, String> {
    if opts.effect == "flow" {
        return Err("the Flow effect runs in the app's GPU preview, not the native engine".into());
    }
    if inputs.is_empty() {
        return Err("no input clip".into());
    }
    let trim = opts.trim.map(Trim::validate).transpose()?;
    if opts.effect == "transition" && trim.is_some() {
        return Err("source section selection is available for single-clip effects".into());
    }
    if opts.effect == "transition" && (opts.frame_range.is_some() || opts.mask.is_some()) {
        return Err("frame intervals and masks are available for single-clip effects".into());
    }

    let dir = unique_workdir()?;
    let out = dir.join("out.mp4");
    let motion_extraction = opts.effect == "motionExtraction";
    let encoding = if motion_extraction {
        AviEncoding::MotionExtraction {
            offset: motion_frame_offset(opts.intensity),
            black_background: opts.motion_black_background,
        }
    } else {
        AviEncoding::Mpeg4 {
            gop: gop_for(&opts.effect),
            qscale: qscale_for(opts.intensity, opts.compression),
        }
    };
    let targets = DropTargets {
        i: opts.drop_i,
        p: opts.drop_p,
    };

    if opts.effect == "transition" {
        if inputs.len() < 2 {
            return Err("transition needs two clips".into());
        }
        let w = (opts.max_dimension / 2) * 2;
        let h = (((opts.max_dimension as f32 * 9.0 / 16.0) / 2.0).round() as u32) * 2;
        let vf = normalize_filter(w, h);
        progress(0.05, "transcoding clip A");
        let a = transcode_to_chunks(&inputs[0], &dir.join("a.avi"), &vf, encoding, None, false)?;
        progress(0.4, "transcoding clip B");
        let b = transcode_to_chunks(&inputs[1], &dir.join("b.avi"), &vf, encoding, None, false)?;
        progress(0.8, "moshing");
        let output_chunks = transition(&a.parsed.chunks, &b.parsed.chunks, targets, opts.intensity);
        let moshed = write_avi(&a.parsed.head, &output_chunks);
        let m = dir.join("m.avi");
        std::fs::write(&m, &moshed).map_err(|e| e.to_string())?;
        progress(0.85, "encoding");
        encode_to_mp4(
            &m,
            &out,
            opts.keep_audio,
            &inputs[0],
            None,
            a.bt709 && b.bt709,
            None,
        )?;
        if opts.comparison {
            encode_transition_reference(
                inputs,
                &dir,
                &a.parsed,
                &b.parsed,
                &output_chunks,
                &vf,
                a.bt709 && b.bt709,
            )?;
        }
        progress(1.0, "done");
        return Ok(out);
    }

    progress(0.05, "transcoding");
    let parsed = transcode_to_chunks(
        &inputs[0],
        &dir.join("work.avi"),
        &fit_filter(opts.max_dimension),
        encoding,
        trim,
        opts.frame_range.is_some() || motion_extraction,
    )?;
    if parsed.clock.as_ref().is_some_and(|clock| clock.count() != parsed.parsed.chunks.len()) {
        return Err("prepared frames do not match the decoded source timestamps".into());
    }
    let frame_count = parsed.parsed.chunks.len();
    let full_source = FrameInterval {
        start: 0,
        out: frame_count,
        invert: false,
    };
    let interval = opts
        .frame_range
        .as_ref()
        .or(motion_extraction.then_some(&full_source));
    validate_frame_interval(interval, frame_count)?;
    validate_mask(opts.mask.as_ref(), frame_count)?;
    progress(0.55, "moshing");
    let moshed_chunks = transform_frame_runs(&parsed.parsed.chunks, opts);
    let moshed = write_avi(&parsed.parsed.head, &moshed_chunks);
    let m = dir.join("m.avi");
    std::fs::write(&m, &moshed).map_err(|e| e.to_string())?;
    progress(0.6, "encoding");
    if interval.is_some() || opts.mask.is_some() || opts.comparison {
        progress(0.6, "preparing clean selection");
        let selection =
            prepare_selection(&inputs[0], &dir, &parsed, &moshed_chunks, opts, interval, trim)?;
        progress(0.75, "compositing selection");
        if interval.is_some() || opts.mask.is_some() {
            encode_selection_to_mp4(
                &m,
                &out,
                &selection,
                opts.keep_audio && (selection.clock.is_none() || parsed.has_audio),
                &inputs[0],
                trim,
                parsed.bt709,
            )?;
        } else {
            // Asking for comparison must not alter the actual effect encode.
            encode_to_mp4(&m, &out, opts.keep_audio, &inputs[0], trim, parsed.bt709, None)?;
        }
        if opts.comparison {
            encode_to_mp4(
                &selection.clean,
                &dir.join("clean-reference.mp4"),
                false,
                &inputs[0],
                trim,
                parsed.bt709,
                selection.clock.as_ref(),
            )?;
        }
    } else {
        encode_to_mp4(&m, &out, opts.keep_audio, &inputs[0], trim, parsed.bt709, None)?;
    }
    progress(1.0, "done");
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FixtureDir(PathBuf);
    impl Drop for FixtureDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn concurrent_jobs_with_the_same_timestamp_keep_separate_inputs() {
        let jobs: Vec<_> = (0..16)
            .map(|index| {
                std::thread::spawn(move || {
                    let dir = FixtureDir(reserve_workdir(u128::MAX).unwrap());
                    std::fs::write(dir.0.join("input"), index.to_string()).unwrap();
                    (index, dir)
                })
            })
            .collect();
        let completed: Vec<_> = jobs.into_iter().map(|job| job.join().unwrap()).collect();
        let paths: std::collections::HashSet<_> = completed.iter().map(|(_, dir)| &dir.0).collect();
        assert_eq!(paths.len(), completed.len());
        for (index, dir) in &completed {
            assert_eq!(
                std::fs::read_to_string(dir.0.join("input")).unwrap(),
                index.to_string()
            );
        }
    }

    fn options(effect: &str, keep_audio: bool) -> MoshOptions {
        MoshOptions {
            effect: effect.into(),
            intensity: 0.7,
            compression: None,
            motion_black_background: false,
            max_dimension: 160,
            keep_audio,
            seed: default_seed(),
            range: Some((0.4, 0.6)),
            frame_range: None,
            trim_to_frame_range: false,
            mask: None,
            comparison: false,
            trim: None,
            drop_i: true,
            drop_p: false,
            repeat: None,
        }
    }

    fn labelled_frames(count: usize) -> Vec<Chunk> {
        (0..count)
            .map(|index| Chunk {
                id: *b"00dc",
                // Deliberately equal P-frame payloads: provenance must use identity,
                // not content equality when mapping duplicates and permutations.
                data: std::rc::Rc::from(vec![0, 0, 1, 0xb6, if index == 0 { 0 } else { 0x40 }]),
            })
            .collect()
    }

    #[test]
    fn exact_and_inverted_intervals_use_pre_effect_frame_indices() {
        let frames = labelled_frames(8);
        let mut opts = options("bloom", false);
        opts.frame_range = Some(FrameInterval {
            start: 2,
            out: 5,
            invert: false,
        });
        validate_frame_interval(opts.frame_range.as_ref(), frames.len()).unwrap();
        let selected = transform_frame_runs(&frames, &opts);
        assert_eq!(
            output_origins(&frames, &selected).unwrap(),
            vec![0, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 6, 7]
        );
        opts.frame_range.as_mut().unwrap().invert = true;
        let inverted = output_origins(&frames, &transform_frame_runs(&frames, &opts)).unwrap();
        assert_eq!(
            inverted,
            vec![0, 1, 1, 1, 1, 2, 3, 4, 5, 5, 5, 5, 6, 6, 6, 6, 7, 7, 7, 7]
        );
        assert!(!frame_is_affected(2, 8, opts.frame_range.as_ref(), opts.range));
        assert!(frame_is_affected(5, 8, opts.frame_range.as_ref(), opts.range));
        opts.frame_range = Some(FrameInterval {
            start: 2,
            out: 5,
            invert: false,
        });
        opts.effect = "reverse".into();
        assert_eq!(
            output_origins(&frames, &transform_frame_runs(&frames, &opts)).unwrap(),
            vec![0, 1, 2, 4, 3, 5, 6, 7]
        );
    }

    #[test]
    fn selection_validation_rejects_bad_bounds_geometry_and_subject_frames() {
        for (start, out) in [(0, 0), (3, 2), (0, 9)] {
            assert!(validate_frame_interval(
                Some(&FrameInterval {
                    start,
                    out,
                    invert: false
                }),
                8
            )
            .is_err());
        }
        let invalid = EffectMask::Rectangle {
            points: vec![
                MaskPoint {
                    x: f64::NAN,
                    y: 0.0,
                },
                MaskPoint { x: 1.0, y: 1.0 },
            ],
            invert: false,
        };
        assert!(validate_mask(Some(&invalid), 8).is_err());
        let invalid = EffectMask::Subject {
            width: 2,
            height: 1,
            frames: vec!["AP8=".into()],
            uncertain_frames: Vec::new(),
            cleared_frames: Vec::new(),
            invert: false,
        };
        assert!(validate_mask(Some(&invalid), 8).is_err());
        assert!(decode_mask_frame("AP8=", 3).is_err());
        assert!(decode_mask_frame("!!!!", 2).is_err());
    }

    #[test]
    fn source_coordinate_masks_and_inversions_match_pixel_centres() {
        let corners = || vec![MaskPoint { x: 0.0, y: 0.0 }, MaskPoint { x: 0.5, y: 1.0 }];
        let rectangle = EffectMask::Rectangle {
            points: corners(),
            invert: false,
        };
        let inverse = EffectMask::Rectangle {
            points: corners(),
            invert: true,
        };
        assert_eq!(
            rasterize_mask(Some(&rectangle), 4, 2, 0).unwrap(),
            vec![255, 255, 0, 0, 255, 255, 0, 0]
        );
        assert_eq!(
            rasterize_mask(Some(&inverse), 4, 2, 0).unwrap(),
            vec![0, 0, 255, 255, 0, 0, 255, 255]
        );
        let polygon = EffectMask::Polygon {
            points: vec![
                MaskPoint { x: 0.0, y: 0.0 },
                MaskPoint { x: 0.5, y: 0.0 },
                MaskPoint { x: 0.5, y: 1.0 },
                MaskPoint { x: 0.0, y: 1.0 },
            ],
            invert: false,
        };
        assert_eq!(
            rasterize_mask(Some(&polygon), 4, 2, 0).unwrap(),
            rasterize_mask(Some(&rectangle), 4, 2, 0).unwrap()
        );
        let ellipse = EffectMask::Ellipse {
            points: vec![MaskPoint { x: 0.0, y: 0.0 }, MaskPoint { x: 1.0, y: 1.0 }],
            invert: false,
        };
        assert_eq!(
            rasterize_mask(Some(&ellipse), 4, 4, 0).unwrap(),
            vec![0, 255, 255, 0, 255, 255, 255, 255, 255, 255, 255, 255, 0, 255, 255, 0]
        );
        let subject = EffectMask::Subject {
            width: 2,
            height: 1,
            frames: vec!["AP8=".into(), "/wA=".into()],
            uncertain_frames: Vec::new(),
            cleared_frames: Vec::new(),
            invert: false,
        };
        assert_eq!(
            rasterize_mask(Some(&subject), 4, 2, 0).unwrap(),
            vec![0, 0, 255, 255, 0, 0, 255, 255]
        );
        assert_eq!(
            rasterize_mask(Some(&subject), 4, 2, 1).unwrap(),
            vec![255, 255, 0, 0, 255, 255, 0, 0]
        );
        let empty = EffectMask::Polygon {
            points: Vec::new(),
            invert: false,
        };
        assert!(rasterize_mask(Some(&empty), 4, 2, 0)
            .unwrap()
            .iter()
            .all(|value| *value == 0));
    }

    #[test]
    fn uncertain_and_manually_cleared_subject_frames_stay_clean_when_inverted() {
        let mask = EffectMask::Subject {
            width: 1,
            height: 1,
            frames: vec!["AA==".into(); 3],
            uncertain_frames: vec![0],
            cleared_frames: vec![1],
            invert: true,
        };
        assert_eq!(rasterize_mask(Some(&mask), 4, 2, 0).unwrap(), vec![0; 8]);
        assert_eq!(rasterize_mask(Some(&mask), 4, 2, 1).unwrap(), vec![0; 8]);
        assert_eq!(
            rasterize_mask(Some(&mask), 4, 2, 2).unwrap(),
            vec![255; 8],
            "a genuinely absent subject still inverts normally"
        );
    }

    fn rgb_frames(path: &Path, width: usize, height: usize) -> Vec<Vec<u8>> {
        let decoded = Command::new(ffmpeg_bin())
            .args([
                "-v",
                "error",
                "-i",
                &path.to_string_lossy(),
                "-map",
                "0:v:0",
                "-pix_fmt",
                "rgb24",
                "-f",
                "rawvideo",
                "-",
            ])
            .output()
            .unwrap();
        assert!(
            decoded.status.success(),
            "{}",
            String::from_utf8_lossy(&decoded.stderr)
        );
        assert_eq!(decoded.stdout.len() % (width * height * 3), 0);
        decoded
            .stdout
            .chunks(width * height * 3)
            .map(<[u8]>::to_vec)
            .collect()
    }

    fn moving_fixture(dir: &Path) -> PathBuf {
        let input = dir.join("selected-source.mp4");
        ff(&[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=160x90:rate=24:duration=1",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=1",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "12",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            &input.to_string_lossy(),
        ])
        .unwrap();
        input
    }

    #[test]
    fn check_source_requires_two_decoded_frames_from_a_local_clip() {
        if !ffmpeg_available() {
            return;
        }
        let dir = FixtureDir(unique_workdir().unwrap());
        let input = moving_fixture(&dir.0);
        let staged = dir.0.join("source");
        std::fs::copy(&input, &staged).unwrap();
        check_source(&staged).unwrap();

        ff(&[
            "-i", &input.to_string_lossy(), "-an", "-frames:v", "1",
            "-c:v", "copy", "-f", "mp4", &staged.to_string_lossy(),
        ]).unwrap();
        assert!(check_source(&staged).unwrap_err().contains("two readable frames"));
        std::fs::write(&staged, b"not a video").unwrap();
        assert!(check_source(&staged).is_err());
        std::fs::write(&staged, b"ffconcat version 1.0\nfile selected-source.mp4\n").unwrap();
        assert!(check_source(&staged).is_err());
    }

    #[test]
    fn motion_extraction_keeps_vfr_and_uses_source_history_before_a_trim() {
        if !ffmpeg_available() {
            return;
        }
        let dir = FixtureDir(unique_workdir().unwrap());
        let input = dir.0.join("graded-vfr.mp4");
        ff(&[
            "-f",
            "lavfi",
            "-i",
            concat!(
                "nullsrc=size=112x24:rate=25:d=0.36,geq=",
                "lum='if(lt(X,16),36,if(lt(X,32),36+2*N,if(lt(X,64),36,",
                "if(lt(X,80),if(lt(N,6),36+16*N,180-16*N),if(lt(X,96),36+16*N,172-16*N)))))':",
                "cb='if(between(X,16,23),32+3*N,if(between(X,24,39),32+24*N,32))':",
                "cr='if(between(X,16,23),210-N,if(between(X,24,39),210-18*N,210))'",
            ),
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=0.36",
            "-vf",
            "select='not(eq(mod(n,3),1))'",
            "-fps_mode",
            "vfr",
            "-c:v",
            "libx264",
            "-crf",
            "0",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            &input.to_string_lossy(),
        ])
        .unwrap();
        let decode = |path: &Path| {
            let output = Command::new(ffmpeg_bin())
                .args([
                    "-v", "error", "-i", &path.to_string_lossy(), "-an", "-fps_mode",
                    "passthrough", "-pix_fmt", "yuv420p", "-f", "rawvideo", "-",
                ])
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            let width = 112;
            let y_size = width * 24;
            let chroma_size = y_size / 4;
            let frame_size = y_size + 2 * chroma_size;
            assert_eq!(output.stdout.len() % frame_size, 0);
            output
                .stdout
                .chunks_exact(frame_size)
                .map(|chunk| {
                    // Static, gentle neutral drift, weak/strong chroma, combined
                    // luma and chroma, pure positive luma, pure negative luma.
                    [8, 24, 40, 56, 72, 88, 104].map(|x| {
                        let chroma = (width / 2) * 6 + x / 2;
                        [
                            chunk[width * 12 + x],
                            chunk[y_size + chroma],
                            chunk[y_size + chroma_size + chroma],
                        ]
                    })
                })
                .collect::<Vec<_>>()
        };
        let close = |actual: [u8; 3], expected: [u8; 3]| {
            assert!(
                actual.iter().zip(expected).all(|(sample, target)| sample.abs_diff(target) <= 3),
                "expected {expected:?}, got {actual:?}"
            );
        };

        let mut opts = options("motionExtraction", true);
        opts.intensity = 3.0 / 11.0;
        opts.motion_black_background = true;
        assert_eq!(motion_frame_offset(opts.intensity), 4);
        assert_eq!(motion_frame_offset(0.0), 1);
        assert_eq!(motion_frame_offset(1.0), 12);
        let output = mosh(&[input.clone()], &opts, &|_, _| {}).unwrap();
        let (_, has_audio, duration) = source_streams(&output, true).unwrap();
        assert!(has_audio);
        assert!((duration.unwrap() - 0.36).abs() < 0.00001);
        let decoded = ff_log(
            &[
                "-i", &output.to_string_lossy(), "-an", "-vf",
                "showinfo=checksum=0", "-f", "null", "-",
            ],
            "info",
        ).unwrap();
        let timestamps: Vec<f64> = decoded
            .lines()
            .filter(|line| line.contains("Parsed_showinfo_"))
            .filter_map(|line| line.split_once(" pts_time:"))
            .map(|(_, fields)| fields.split_whitespace().next().unwrap().parse().unwrap())
            .collect();
        let expected_timestamps = [0.0, 0.08, 0.12, 0.20, 0.24, 0.32];
        assert_eq!(timestamps.len(), expected_timestamps.len());
        for (actual, expected) in timestamps.iter().zip(expected_timestamps) {
            assert!((actual - expected).abs() < 0.00001, "expected {expected}, got {actual}");
        }
        let black = decode(&output);
        assert_eq!(black.len(), 6);
        for first_frame_patch in black[0] {
            close(first_frame_patch, [16, 128, 128]);
        }
        close(black[2][0], [16, 128, 128]);
        let [gentle_luma, _, _] = black[5][1];
        assert!(gentle_luma <= 30, "weak neutral drift was too bright: {gentle_luma}");
        remove_result(&output);

        opts.motion_black_background = false;
        let output = mosh(&[input.clone()], &opts, &|_, _| {}).unwrap();
        let gray = decode(&output);
        assert_eq!(gray.len(), 6);
        close(gray[0][4], [126, 128, 128]);
        close(gray[2][0], [126, 128, 128]);
        close(gray[5][1], [132, 128, 128]);
        close(gray[2][3], [126, 164, 101]);
        close(gray[2][4], [150, 164, 101]);
        for patch in [3, 4] {
            let [y, u, v] = black[2][patch];
            let [_, gu, gv] = gray[2][patch];
            assert!(
                y >= 50 && u.abs_diff(gu) <= 3 && v.abs_diff(gv) <= 3,
                "strong motion lost color: black {:?}, gray {:?}", black[2][patch], gray[2][patch]
            );
        }
        let [weak_y, weak_u, weak_v] = black[2][2];
        assert!(
            (19..35).contains(&weak_y)
                && weak_u.abs_diff(128) < gray[2][2][1].abs_diff(128)
                && weak_v.abs_diff(128) <= gray[2][2][2].abs_diff(128) + 1,
            "weak chroma should fade rather than cross a hard key: {:?}", black[2][2]
        );
        let [positive, pu, pv] = black[2][5];
        let [negative, nu, nv] = black[2][6];
        assert!(
            negative >= 32 && positive > negative + 8,
            "positive and negative luma should remain visible and distinct: {positive}, {negative}"
        );
        assert!(gray[2][5][0] > 126 && gray[2][6][0] < 126);
        close([16, pu, pv], [16, 128, 128]);
        close([16, nu, nv], [16, 128, 128]);
        let [_, capped_u, capped_v] = black[5][3];
        let [_, source_u, source_v] = gray[5][3];
        assert!(128 < capped_u && capped_u < source_u);
        assert!(source_v < capped_v && capped_v < 128);
        let chroma_slope = |u: u8, v: u8| f32::from(128 - v) / f32::from(u - 128);
        assert!((chroma_slope(capped_u, capped_v) - chroma_slope(source_u, source_v)).abs() < 0.08);
        remove_result(&output);

        opts.motion_black_background = true;
        opts.frame_range = Some(FrameInterval {
            start: 2,
            out: 3,
            invert: false,
        });
        opts.trim_to_frame_range = true;
        opts.comparison = true;
        opts.mask = Some(EffectMask::Rectangle {
            points: vec![MaskPoint { x: 0.0, y: 0.0 }, MaskPoint { x: 0.6, y: 1.0 }],
            invert: false,
        });
        let output = mosh(&[input], &opts, &|_, _| {}).unwrap();
        let (_, has_audio, duration) = source_streams(&output, true).unwrap();
        assert!(has_audio);
        assert!((duration.unwrap() - 0.08).abs() < 0.00001);
        let frames = decode(&output);
        let clean = decode(&output.with_file_name("clean-reference.mp4"));
        assert_eq!(frames.len(), 1);
        assert_eq!(clean.len(), 1);
        close(frames[0][0], [16, 128, 128]);
        close(frames[0][3], black[2][3]);
        close(frames[0][4], [84, 104, 156]);
        close(clean[0][0], [36, 32, 210]);
        close(clean[0][4], [84, 104, 156]);
        remove_result(&output);
    }

    #[test]
    fn decoded_temporal_gate_cleans_prefix_and_tail_after_repeats() {
        if !ffmpeg_available() {
            return;
        }
        let dir = FixtureDir(unique_workdir().unwrap());
        let input = moving_fixture(&dir.0);
        let source = rgb_frames(&input, 160, 90);
        let mut opts = options("bloom", true);
        opts.range = None;
        opts.frame_range = Some(FrameInterval {
            start: 8,
            out: 16,
            invert: false,
        });
        opts.comparison = true;
        let out = mosh(&[input], &opts, &|_, _| {}).unwrap();
        let result = rgb_frames(&out, 160, 90);
        assert_eq!(
            result.len(),
            48,
            "eight input P-frames gain three copies each"
        );
        let reference = rgb_frames(&out.with_file_name("clean-reference.mp4"), 160, 90);
        assert_eq!(reference.len(), result.len());
        for index in 0..8 {
            let difference = mean_pixel_difference(&source[index], &result[index]);
            assert!(difference < 4.0, "clean prefix frame{index}: {difference}");
        }
        for index in 16..24 {
            let difference = mean_pixel_difference(&source[index], &result[index + 24]);
            assert!(
                difference < 4.0,
                "clean tail frame{index} after shifted Out: {difference}"
            );
        }
        let strongest = (8..40)
            .map(|index| mean_pixel_difference(&reference[index], &result[index]))
            .fold(0.0, f64::max);
        assert!(
            strongest > 4.0,
            "the selected interval must actually glitch: {strongest}"
        );
        let description = Command::new(ffmpeg_bin())
            .args(["-hide_banner", "-i", &out.to_string_lossy()])
            .output()
            .unwrap();
        assert!(String::from_utf8_lossy(&description.stderr).contains("Audio:"));
        remove_result(&out);
    }

    #[test]
    fn trimmed_final_vfr_frame_uses_presentation_duration_and_decoder_preroll() {
        if !ffmpeg_available() {
            return;
        }
        let dir = FixtureDir(unique_workdir().unwrap());
        let input = dir.0.join("variable.mp4");
        ff(&[
            "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=24:duration=2",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2",
            "-vf", "select='not(eq(mod(n,3),1))'", "-fps_mode", "vfr",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
            &input.to_string_lossy(),
        ]).unwrap();
        let mut opts = options("bloom", true);
        opts.intensity = 0.4;
        opts.frame_range = Some(FrameInterval { start: 31, out: 32, invert: false });
        opts.trim_to_frame_range = true;
        opts.comparison = true;

        let out = mosh(&[input], &opts, &|_, _| {}).unwrap();
        let reference = out.with_file_name("clean-reference.mp4");
        for path in [&out, &reference] {
            let (_, has_audio, duration) = source_streams(path, true).unwrap();
            assert_eq!(has_audio, path == &out);
            assert!((duration.unwrap() - 0.125).abs() < 0.00001);
            assert_eq!(rgb_frames(path, 160, 90).len(), 3);
        }
        remove_result(&out);
    }

    #[test]
    fn decoded_empty_mask_preserves_reversed_source_provenance_at_actual_cadence() {
        if !ffmpeg_available() {
            return;
        }
        let dir = FixtureDir(unique_workdir().unwrap());
        let input = moving_fixture(&dir.0);
        let source = rgb_frames(&input, 160, 90);
        let mut opts = options("reverse", false);
        opts.range = None;
        opts.mask = Some(EffectMask::Polygon {
            points: Vec::new(),
            invert: false,
        });
        opts.comparison = true;
        let out = mosh(&[input], &opts, &|_, _| {}).unwrap();
        let result = rgb_frames(&out, 160, 90);
        assert_eq!(result.len(), 24);
        assert_eq!(
            frame_hashes(&out).1,
            frame_hashes(&out.with_file_name("clean-reference.mp4")).1,
            "an empty mask must match the identically encoded clean reference"
        );
        let origins = std::iter::once(0).chain((1..24).rev());
        for (index, origin) in origins.enumerate() {
            let difference = mean_pixel_difference(&source[origin], &result[index]);
            assert!(
                difference < 3.0,
                "reordered clean frame{index} from{origin}: {difference}"
            );
        }
        let (timing, _) = frame_hashes(&out);
        assert!(timing.contains("#tb 0: 1/24"), "{timing}");
        remove_result(&out);
    }

    fn region_difference(a: &[u8], b: &[u8], left: usize, right: usize) -> f64 {
        let mut total = 0usize;
        for y in 0..90 {
            for x in left..right {
                for channel in 0..3 {
                    let index = (y * 160 + x) * 3 + channel;
                    total += a[index].abs_diff(b[index]) as usize;
                }
            }
        }
        total as f64 / ((right - left) * 90 * 3) as f64
    }

    #[test]
    fn decoded_spatial_and_subject_masks_preserve_the_unselected_pixels() {
        if !ffmpeg_available() {
            return;
        }
        let dir = FixtureDir(unique_workdir().unwrap());
        let input = moving_fixture(&dir.0);
        let masks = [
            EffectMask::Rectangle {
                points: vec![MaskPoint { x: 0.0, y: 0.0 }, MaskPoint { x: 0.5, y: 1.0 }],
                invert: false,
            },
            EffectMask::Rectangle {
                points: vec![MaskPoint { x: 0.0, y: 0.0 }, MaskPoint { x: 0.5, y: 1.0 }],
                invert: true,
            },
            EffectMask::Subject {
                width: 2,
                height: 1,
                frames: (0..24)
                    .map(|index| {
                        if index % 2 == 0 {
                            "/wA=".into()
                        } else {
                            "AP8=".into()
                        }
                    })
                    .collect(),
                uncertain_frames: Vec::new(),
                cleared_frames: Vec::new(),
                invert: false,
            },
        ];
        for (case, mask) in masks.into_iter().enumerate() {
            let mut opts = options("bloom", false);
            opts.range = None;
            opts.mask = Some(mask);
            opts.comparison = true;
            let out = mosh(&[input.clone()], &opts, &|_, _| {}).unwrap();
            let effect = rgb_frames(&out, 160, 90);
            let clean = rgb_frames(&out.with_file_name("clean-reference.mp4"), 160, 90);
            assert_eq!(effect.len(), 93);
            assert_eq!(effect.len(), clean.len());
            let mut strongest = 0.0f64;
            for index in 0..effect.len() {
                let origin = if index == 0 { 0 } else { 1 + (index - 1) / 4 };
                let left_selected = if case == 2 {
                    origin % 2 == 0
                } else {
                    case == 0
                };
                // Stay one chroma/codec block away from the hard mask edge.
                let (selected, untouched) = if left_selected {
                    ((0, 64), (96, 160))
                } else {
                    ((96, 160), (0, 64))
                };
                let outside =
                    region_difference(&effect[index], &clean[index], untouched.0, untouched.1);
                assert!(
                    outside < 4.0,
                    "case{case} frame{index} source{origin}: unselected region changed by{outside}"
                );
                strongest = strongest.max(region_difference(
                    &effect[index],
                    &clean[index],
                    selected.0,
                    selected.1,
                ));
            }
            assert!(
                strongest > 5.0,
                "case{case}: the selected region did not visibly glitch: {strongest}"
            );
            remove_result(&out);
        }
    }

    #[test]
    fn requesting_a_reference_preserves_effect_pixels_and_fractional_cadence() {
        if !ffmpeg_available() {
            return;
        }
        let dir = FixtureDir(unique_workdir().unwrap());
        let input = dir.0.join("fractional.mp4");
        ff(&[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=160x90:rate=30000/1001:duration=0.4",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            &input.to_string_lossy(),
        ])
        .unwrap();
        let mut opts = options("shuffle", false);
        opts.range = None;
        let plain = mosh(&[input.clone()], &opts, &|_, _| {}).unwrap();
        opts.comparison = true;
        let paired = mosh(&[input], &opts, &|_, _| {}).unwrap();
        let reference = paired.with_file_name("clean-reference.mp4");
        let (timing, frames) = frame_hashes(&paired);
        let (reference_timing, reference_frames) = frame_hashes(&reference);
        assert_eq!(
            frames,
            frame_hashes(&plain).1,
            "comparison must not change the effect encode"
        );
        assert_eq!(frames.len(), reference_frames.len());
        assert!(timing.contains("#tb 0: 1001/30000"), "{timing}");
        assert!(
            reference_timing.contains("#tb 0: 1001/30000"),
            "{reference_timing}"
        );
        remove_result(&plain);
        remove_result(&paired);
    }

    #[test]
    fn transition_reference_switches_to_b_and_uses_the_existing_a_cadence() {
        if !ffmpeg_available() {
            return;
        }
        let dir = FixtureDir(unique_workdir().unwrap());
        let a = dir.0.join("red-a.mp4");
        let b = dir.0.join("blue-b.mp4");
        for (path, source) in [
            (&a, "color=red:size=160x90:rate=24:duration=0.5"),
            (&b, "color=blue:size=120x120:rate=24:duration=0.5"),
        ] {
            ff(&[
                "-f",
                "lavfi",
                "-i",
                source,
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
                &path.to_string_lossy(),
            ])
            .unwrap();
        }
        let mut opts = options("transition", false);
        opts.intensity = 0.0;
        opts.comparison = true;
        let out = mosh(&[a, b], &opts, &|_, _| {}).unwrap();
        let reference = out.with_file_name("clean-reference.mp4");
        let frames = rgb_frames(&reference, 160, 90);
        assert_eq!(
            frames.len(),
            23,
            "A retains12 frames and B loses its first keyframe from12"
        );
        assert_eq!(frame_hashes(&out).1.len(), frames.len());
        for (index, frame) in frames.iter().enumerate() {
            let centre = (45 * 160 + 80) * 3;
            if index < 12 {
                assert!(
                    frame[centre] > 200 && frame[centre + 2] < 30,
                    "reference frame{index} should show sourceA"
                );
            } else {
                assert!(
                    frame[centre + 2] > 200 && frame[centre] < 30,
                    "reference frame{index} must show sourceB after the cut"
                );
                assert!(
                    frame[(45 * 160 + 10) * 3 + 2] < 30,
                    "square sourceB must retain normalized letterboxing"
                );
            }
        }
        assert!(
            frame_hashes(&reference).0.contains("#tb 0: 1/24"),
            "B must follow the existing transition's A cadence"
        );
        remove_result(&out);
    }

    #[test]
    fn mixed_cadence_transition_preserves_effect_and_declines_a_false_reference() {
        if !ffmpeg_available() {
            return;
        }
        let dir = FixtureDir(unique_workdir().unwrap());
        let a = moving_fixture(&dir.0);
        let b = dir.0.join("slower-b.mp4");
        ff(&[
            "-f",
            "lavfi",
            "-i",
            "color=blue:size=120x120:rate=12:duration=0.5",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            &b.to_string_lossy(),
        ])
        .unwrap();
        let mut opts = options("transition", false);
        let plain = mosh(&[a.clone(), b.clone()], &opts, &|_, _| {}).unwrap();
        opts.comparison = true;
        let paired = mosh(&[a, b], &opts, &|_, _| {}).unwrap();
        assert!(!paired.with_file_name("clean-reference.mp4").exists());
        assert_eq!(
            frame_hashes(&plain),
            frame_hashes(&paired),
            "comparison must not repair or alter legacy transition cadence"
        );
        remove_result(&plain);
        remove_result(&paired);
    }

    #[test]
    fn compression_is_independent_of_effect_amount() {
        for effect in [
            "bloom",
            "bloomBurst",
            "shuffle",
            "stutter",
            "sort",
            "reverse",
            "transition",
        ] {
            let mut opts = options(effect, false);
            opts.compression = Some(8.0);
            for intensity in [0.0, 0.35, 0.7, 1.0] {
                opts.intensity = intensity;
                assert_eq!(
                    qscale_for(opts.intensity, opts.compression),
                    8,
                    "{effect} amount {intensity}"
                );
            }
        }
    }

    #[test]
    fn compression_snaps_clamps_and_handles_non_finite_values() {
        for (input, expected) in [
            (3.0, 4),
            (4.0, 4),
            (6.49, 6),
            (6.5, 7),
            (8.0, 8),
            (9.0, 9),
            (12.0, 9),
            (f32::NAN, 8),
            (f32::INFINITY, 8),
            (f32::NEG_INFINITY, 8),
        ] {
            assert_eq!(qscale_for(0.0, Some(input)), expected);
        }
    }

    #[test]
    fn compression_omitted_preserves_legacy_amount_mapping() {
        for (amount, expected) in [(0.0, 4), (0.7, 8), (1.0, 9)] {
            assert_eq!(qscale_for(amount, None), expected);
        }
    }

    fn ffmpeg_available() -> bool {
        Command::new(ffmpeg_bin())
            .arg("-version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }

    fn frame_hashes(path: &Path) -> (String, Vec<String>) {
        let output = Command::new(ffmpeg_bin())
            .args([
                "-v",
                "error",
                "-i",
                &path.to_string_lossy(),
                "-map",
                "0:v:0",
                "-f",
                "framemd5",
                "-",
            ])
            .output()
            .expect("run independent decoder");
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let text = String::from_utf8(output.stdout).unwrap();
        let hashes = text
            .lines()
            .filter(|line| !line.starts_with('#') && !line.is_empty())
            .map(|line| line.rsplit(',').next().unwrap().trim().to_owned())
            .collect();
        (text, hashes)
    }

    fn first_rgb(path: &Path) -> Vec<u8> {
        let decoded = Command::new(ffmpeg_bin())
            .args([
                "-v",
                "error",
                "-i",
                &path.to_string_lossy(),
                "-map",
                "0:v:0",
                "-frames:v",
                "1",
                "-pix_fmt",
                "rgb24",
                "-f",
                "rawvideo",
                "-",
            ])
            .output()
            .unwrap();
        assert!(
            decoded.status.success(),
            "{}",
            String::from_utf8_lossy(&decoded.stderr)
        );
        decoded.stdout
    }

    fn mean_pixel_difference(a: &[u8], b: &[u8]) -> f64 {
        assert_eq!(a.len(), b.len());
        a.iter()
            .zip(b)
            .map(|(a, b)| (*a as f64 - *b as f64).abs())
            .sum::<f64>()
            / a.len() as f64
    }

    fn remove_result(path: &Path) {
        if let Some(dir) = path.parent() {
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn cached_transcodes_reproduce_uncached_effects_and_comparisons() {
        if !ffmpeg_available() {
            return;
        }
        let dir = FixtureDir(unique_workdir().unwrap());
        let input = moving_fixture(&dir.0);
        let cache = dir.0.join("cache");
        std::fs::create_dir(&cache).unwrap();
        let job = Job { cache: Some(cache.clone()), ..Job::default() };
        for effect in ["bloom", "shuffle", "bloom", "motionExtraction", "motionExtraction"] {
            let mut opts = options(effect, false);
            opts.range = None;
            opts.comparison = true;
            opts.frame_range = Some(FrameInterval { start: 0, out: 24, invert: false });
            let plain = mosh(&[input.clone()], &opts, &|_, _| {}).unwrap();
            let cached = mosh_job(&[input.clone()], &opts, &|_, _| {}, &job).unwrap();
            for name in ["out.mp4", "clean-reference.mp4"] {
                assert_eq!(
                    frame_hashes(&plain.with_file_name(name)).0,
                    frame_hashes(&cached.with_file_name(name)).0,
                    "{effect} {name} differs when its transcodes come from the cache",
                );
            }
            remove_result(&plain);
            remove_result(&cached);
        }
        let entries = std::fs::read_dir(&cache).unwrap().count();
        // One MPEG-4 transcode shared by Bloom and Shuffle and one lossless
        // Motion transcode (each a stream plus its metadata), and one clean
        // source shared by all three.
        assert_eq!(entries, 2 + 2 + 1, "every distinct transcode is stored once");
    }

    #[test]
    fn cancelling_a_job_kills_ffmpeg_and_reports_cancellation() {
        if !ffmpeg_available() {
            return;
        }
        let dir = FixtureDir(unique_workdir().unwrap());
        let input = dir.0.join("long.mp4");
        ff(&[
            "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=40",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
            &input.to_string_lossy(),
        ])
        .unwrap();
        let job = Job::default();
        let flag = job.cancel.clone();
        let started = std::time::Instant::now();
        let canceller = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            flag.store(true, Ordering::SeqCst);
        });
        let mut opts = options("bloom", false);
        opts.max_dimension = 1280;
        let result = mosh_job(&[input], &opts, &|_, _| {}, &job);
        canceller.join().unwrap();
        assert_eq!(result.unwrap_err(), CANCELLED);
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "cancellation took {:?}",
            started.elapsed()
        );
        // A cancelled job never spawns another process.
        let job_again = mosh_job(&[dir.0.join("long.mp4")], &opts, &|_, _| {}, &job);
        assert_eq!(job_again.unwrap_err(), CANCELLED);
    }

    #[test]
    fn audio_does_not_remove_duplicated_video_frames() {
        if !ffmpeg_available() {
            eprintln!("ffmpeg unavailable: media test skipped");
            return;
        }
        let dir = FixtureDir(unique_workdir().unwrap());
        let input = dir.0.join("source.mp4");
        ff(&[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=160x90:rate=24:duration=2",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=2",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            &input.to_string_lossy(),
        ])
        .unwrap();
        let a = mosh(&[input.clone()], &options("bloom", false), &|_, _| {}).unwrap();
        let b = mosh(&[input], &options("bloom", true), &|_, _| {}).unwrap();
        let (_, a_frames) = frame_hashes(&a);
        let (_, b_frames) = frame_hashes(&b);
        assert!(a_frames.len() > 48, "fixture must extend visual duration");
        assert_eq!(
            a_frames, b_frames,
            "Keep audio must preserve every visual frame"
        );
        remove_result(&a);
        remove_result(&b);
    }

    #[test]
    fn section_seeks_video_and_audio_together() {
        if !ffmpeg_available() {
            eprintln!("ffmpeg unavailable: media test skipped");
            return;
        }
        let dir = FixtureDir(unique_workdir().unwrap());
        let input = dir.0.join("source.mp4");
        ff(&[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=160x90:rate=24:duration=3",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=880:sample_rate=48000:duration=3",
            "-af",
            "volume=0:enable='lt(t,1)'",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            &input.to_string_lossy(),
        ])
        .unwrap();
        let mut opts = options("shuffle", true);
        opts.trim = Some(Trim {
            start: 1.25,
            end: 2.25,
        });
        let out = mosh(&[input], &opts, &|_, _| {}).unwrap();
        assert_eq!(
            frame_hashes(&out).1.len(),
            24,
            "only the selected second is exported"
        );
        let pcm = Command::new(ffmpeg_bin())
            .args([
                "-v",
                "error",
                "-i",
                &out.to_string_lossy(),
                "-t",
                "0.1",
                "-map",
                "0:a:0",
                "-ac",
                "1",
                "-f",
                "f32le",
                "-",
            ])
            .output()
            .unwrap();
        assert!(
            pcm.status.success(),
            "{}",
            String::from_utf8_lossy(&pcm.stderr)
        );
        let samples: Vec<f32> = pcm
            .stdout
            .chunks_exact(4)
            .map(|bytes| f32::from_le_bytes(bytes.try_into().unwrap()))
            .collect();
        let rms = (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt();
        assert!(
            rms > 0.02,
            "audio must begin at 1.25s (audible tone), not source start (silence); RMS={rms}"
        );
        remove_result(&out);
    }

    #[test]
    fn silent_portrait_input_with_keep_audio_remains_valid_and_bounded() {
        if !ffmpeg_available() {
            eprintln!("ffmpeg unavailable: media test skipped");
            return;
        }
        let dir = FixtureDir(unique_workdir().unwrap());
        let input = dir.0.join("portrait.mp4");
        ff(&[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=160x320:rate=24:duration=0.5",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            &input.to_string_lossy(),
        ])
        .unwrap();
        let mut opts = options("shuffle", true);
        opts.max_dimension = 240;
        let out = mosh(&[input], &opts, &|_, _| {}).unwrap();
        let (decoded, frames) = frame_hashes(&out);
        assert_eq!(frames.len(), 12);
        assert!(
            decoded.contains("120x240"),
            "portrait longest edge should be capped, decoder header: {decoded}"
        );
        remove_result(&out);
    }

    #[test]
    fn unexpected_audio_mux_failure_is_reported_instead_of_exporting_silently() {
        if !ffmpeg_available() {
            eprintln!("ffmpeg unavailable: media test skipped");
            return;
        }
        let dir = FixtureDir(unique_workdir().unwrap());
        let avi = dir.0.join("moshed.avi");
        let invalid_audio = dir.0.join("unreadable-audio.in");
        let output = dir.0.join("output.mp4");
        ff(&[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=160x90:rate=24:duration=0.25",
            "-c:v",
            "mpeg4",
            "-vtag",
            "xvid",
            "-bf",
            "0",
            &avi.to_string_lossy(),
        ])
        .unwrap();
        std::fs::write(
            &invalid_audio,
            b"intentionally unreadable media for mux failure",
        )
        .unwrap();
        let error = encode_to_mp4(&avi, &output, true, &invalid_audio, None, false, None).unwrap_err();
        assert!(
            error.contains("ffmpeg failed"),
            "error should reach the caller: {error}"
        );
        assert!(
            !output.exists(),
            "a failed audio request must not produce a silent fallback export"
        );
    }

    #[test]
    fn identified_hlg_and_pq_are_converted_to_sdr_pixels_before_tagging() {
        if !ffmpeg_available() {
            eprintln!("ffmpeg unavailable: media test skipped");
            return;
        }
        let filters = Command::new(ffmpeg_bin())
            .args(["-hide_banner", "-filters"])
            .output()
            .unwrap();
        if !String::from_utf8_lossy(&filters.stdout).contains(" zscale ") {
            eprintln!("zscale unavailable: HDR media test skipped (run with shipped DMOSH_FFMPEG)");
            return;
        }
        let dir = FixtureDir(unique_workdir().unwrap());
        for transfer in ["arib-std-b67", "smpte2084"] {
            let hdr = dir.0.join(format!("{transfer}.mkv"));
            // Generate true HDR code values from an explicitly709 source,
            // rather than relabelling an SDR test pattern as HDR.
            let to_hdr = format!("format=yuv444p10le,zscale=pin=bt709:tin=bt709:min=bt709:rin=tv:p=bt2020:t={transfer}:m=bt2020nc:r=tv,format=yuv420p10le");
            ff(&[
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=160x90:rate=24:duration=0.25",
                "-vf",
                &to_hdr,
                "-c:v",
                "ffv1",
                "-color_primaries",
                "bt2020",
                "-color_trc",
                transfer,
                "-colorspace",
                "bt2020nc",
                "-color_range",
                "tv",
                &hdr.to_string_lossy(),
            ])
            .unwrap();
            assert!(source_streams(&hdr, false).unwrap().0.contains(transfer));

            // Deliberately mislabel identical HDR samples only in the control.
            // Comparing full exports shows the implementation transforms pixel
            // values, rather than merely changing output metadata to709.
            let relabelled = dir.0.join(format!("{transfer}-control.mkv"));
            ff(&[
                "-i",
                &hdr.to_string_lossy(),
                "-vf",
                "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709",
                "-c:v",
                "ffv1",
                "-pix_fmt",
                "yuv420p10le",
                &relabelled.to_string_lossy(),
            ])
            .unwrap();
            let mut opts = options("shuffle", false);
            opts.intensity = 0.0;
            opts.range = None;
            let converted = mosh(&[hdr], &opts, &|_, _| {}).unwrap();
            let control = mosh(&[relabelled], &opts, &|_, _| {}).unwrap();
            let description = source_streams(&converted, false).unwrap().0;
            assert!(description.contains("bt709"), "{transfer}: {description}");
            assert!(!description.contains(transfer));
            assert_eq!(frame_hashes(&converted).1.len(), 6);
            let difference = mean_pixel_difference(&first_rgb(&converted), &first_rgb(&control));
            assert!(difference > 5.0, "{transfer}: tone mapping should change HDR pixel values, mean difference={difference}");
            remove_result(&converted);
            remove_result(&control);
        }
    }

    #[test]
    fn sdr_is_not_tone_mapped_and_unknown_color_is_not_declared709() {
        if !ffmpeg_available() {
            eprintln!("ffmpeg unavailable: media test skipped");
            return;
        }
        let dir = FixtureDir(unique_workdir().unwrap());
        for tagged in [false, true] {
            let input = dir.0.join(format!("sdr-{tagged}.mp4"));
            let mut args = vec![
                "-f",
                "lavfi",
                "-i",
                "color=c=red:size=160x90:rate=24:duration=0.25",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
            ];
            if tagged {
                // lavfi's red starts with601 YUV samples. Convert that matrix
                // before declaring709; metadata alone is not a valid709 fixture.
                args.extend_from_slice(&[
                    "-vf",
                    "scale=in_color_matrix=bt601:out_color_matrix=bt709",
                ]);
                args.extend_from_slice(&BT709_ARGS);
            }
            let name = input.to_string_lossy();
            args.push(&name);
            ff(&args).unwrap();
            let mut opts = options("shuffle", false);
            opts.intensity = 0.0;
            opts.range = None;
            let out = mosh(&[input.clone()], &opts, &|_, _| {}).unwrap();
            let description = source_streams(&out, false).unwrap().0;
            assert_eq!(
                description.contains("bt709"),
                tagged,
                "SDR metadata: {description}"
            );
            let source_rgb = first_rgb(&input);
            let output_rgb = first_rgb(&out);
            let difference = mean_pixel_difference(&source_rgb, &output_rgb);
            assert!(difference < 3.0, "SDR solid color should pass without HDR tone mapping; tagged={tagged}, mean difference={difference}, inputRGB={:?}, outputRGB={:?}", &source_rgb[..3], &output_rgb[..3]);
            remove_result(&out);
        }
    }
}
