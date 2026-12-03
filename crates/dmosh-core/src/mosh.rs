//! Native datamosh orchestration: ffmpeg transcode → frame surgery → re-encode.
//! Mirrors `src/mosh/datamosh.ts` but shells out to a native ffmpeg (no wasm
//! ceiling, multithreaded, libx264 — we distribute directly, so GPL is fine).

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Deserialize;

use crate::avi::{parse_avi, write_avi, Chunk};
use crate::ops::{
    apply_windowed, bloom, bloom_burst, reverse, shuffle, sort_by_motion, stutter, transition,
    DropTargets,
};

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
    #[serde(default = "default_max_dim")]
    pub max_dimension: u32,
    #[serde(default)]
    pub keep_audio: bool,
    #[serde(default = "default_seed")]
    pub seed: u32,
    #[serde(default)]
    pub range: Option<(f32, f32)>,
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

fn ff(args: &[&str]) -> Result<(), String> {
    let bin = ffmpeg_bin();
    let output = Command::new(&bin)
        .args(["-hide_banner", "-loglevel", "error", "-y"])
        .args(args)
        .output()
        .map_err(|e| format!("could not run ffmpeg ('{bin}'): {e}"))?;
    if !output.status.success() {
        let tail = String::from_utf8_lossy(&output.stderr);
        let tail = &tail[tail.len().saturating_sub(600)..];
        return Err(format!("ffmpeg failed: {tail}"));
    }
    Ok(())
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
/// with 1 because this deliberately has no output. Only the first video stream
/// description is retained; camera/location metadata is not exposed to the UI.
fn video_description(input: &Path) -> Result<String, String> {
    let bin = ffmpeg_bin();
    let output = Command::new(&bin)
        .args(["-hide_banner", "-i", &input.to_string_lossy()])
        .output()
        .map_err(|e| format!("could not inspect source video ('{bin}'): {e}"))?;
    String::from_utf8_lossy(&output.stderr)
        .lines()
        .find(|line| line.contains("Stream #") && line.contains("Video:"))
        .map(str::to_owned)
        .ok_or_else(|| "could not read a video stream from this file".into())
}

struct PreparedAvi {
    parsed: crate::avi::ParsedAvi,
    bt709: bool,
}

fn transcode_to_chunks(
    input: &Path,
    out_avi: &Path,
    vfilter: &str,
    gop: u32,
    qscale: u32,
    trim: Option<Trim>,
) -> Result<PreparedAvi, String> {
    let description = video_description(input)?;
    let hdr = description.contains("arib-std-b67") || description.contains("smpte2084");
    // Transform HDR pixels before assigning SDR metadata. Untagged inputs are
    // preserved without guessing a transfer function or labelling them709.
    let filter = if hdr {
        format!("{vfilter},{HDR_TO_SDR_FILTER}")
    } else {
        vfilter.to_owned()
    };
    let mut args = section_input_args(input, trim);
    args.extend([
        "-an".into(),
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
        out_avi.to_string_lossy().into_owned(),
    ]);
    ff(&args.iter().map(String::as_str).collect::<Vec<_>>()).map_err(|error| {
        if hdr && error.contains("No such filter") {
            "this ffmpeg build cannot convert HDR footage; use the bundled desktop ffmpeg or convert the source to SDR".into()
        } else { error }
    })?;
    let bytes = std::fs::read(out_avi).map_err(|e| e.to_string())?;
    Ok(PreparedAvi {
        parsed: parse_avi(&bytes)?,
        bt709: hdr || description.contains("bt709"),
    })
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

    let dir = unique_workdir()?;
    let out = dir.join("out.mp4");
    let gop = gop_for(&opts.effect);
    let qscale = qscale_for(opts.intensity, opts.compression);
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
        let a = transcode_to_chunks(&inputs[0], &dir.join("a.avi"), &vf, gop, qscale, None)?;
        progress(0.4, "transcoding clip B");
        let b = transcode_to_chunks(&inputs[1], &dir.join("b.avi"), &vf, gop, qscale, None)?;
        progress(0.8, "moshing");
        let moshed = write_avi(
            &a.parsed.head,
            &transition(&a.parsed.chunks, &b.parsed.chunks, targets, opts.intensity),
        );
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
        )?;
        progress(1.0, "done");
        return Ok(out);
    }

    progress(0.05, "transcoding");
    let parsed = transcode_to_chunks(
        &inputs[0],
        &dir.join("work.avi"),
        &fit_filter(opts.max_dimension),
        gop,
        qscale,
        trim,
    )?;
    progress(0.55, "moshing");
    let moshed_chunks = apply_windowed(
        |cs| apply_single(&opts.effect, cs, opts),
        &parsed.parsed.chunks,
        opts.range,
    );
    let moshed = write_avi(&parsed.parsed.head, &moshed_chunks);
    let m = dir.join("m.avi");
    std::fs::write(&m, &moshed).map_err(|e| e.to_string())?;
    progress(0.6, "encoding");
    encode_to_mp4(&m, &out, opts.keep_audio, &inputs[0], trim, parsed.bt709)?;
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
            max_dimension: 160,
            keep_audio,
            seed: default_seed(),
            range: Some((0.4, 0.6)),
            trim: None,
            drop_i: true,
            drop_p: false,
            repeat: None,
        }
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
        let error = encode_to_mp4(&avi, &output, true, &invalid_audio, None, false).unwrap_err();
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
            assert!(video_description(&hdr).unwrap().contains(transfer));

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
            let description = video_description(&converted).unwrap();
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
            let description = video_description(&out).unwrap();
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
