use std::path::{Path, PathBuf};

use super::{ff, section_input_args, FrameInterval, Trim};

// AVI frame surgery uses an ordinal clock. Real presentation timestamps are
// assigned only after decoding, compositing and choosing the output frames.
pub(super) const ORDINAL_CLOCK: &str = "settb=1/25,setpts=N:strip_fps=1";
pub(super) const ORDINAL_ARGS: [&str; 4] = ["-fps_mode", "passthrough", "-enc_time_base", "1:25"];

pub(super) struct SourceClock {
    boundaries_us: Vec<i64>,
}

fn log_number(line: &str, label: &str) -> Option<i64> {
    line.split_once(label)?
        .1
        .split_whitespace()
        .next()?
        .parse()
        .ok()
}

impl SourceClock {
    pub(super) fn from_log(log: &str, stream_duration: Option<f64>) -> Result<Self, String> {
        let mut time_base = None;
        let mut frames = Vec::new();
        for line in log.lines().filter(|line| line.contains("Parsed_showinfo_")) {
            if let Some((_, base)) = line.split_once("config in time_base: ") {
                time_base = base
                    .split(',')
                    .next()
                    .and_then(|base| base.split_once('/'))
                    .and_then(|(num, den)| {
                        Some((num.parse::<i64>().ok()?, den.parse::<i64>().ok()?))
                    });
            }
            if line.contains("] n:") {
                let pts = log_number(line, " pts:")
                    .ok_or("a decoded source frame has no presentation timestamp")?;
                frames.push((pts, log_number(line, " duration:")));
            }
        }
        let (num, den) = time_base
            .filter(|(num, den)| *num > 0 && *den > 0)
            .ok_or("could not read the decoded source time base")?;
        let &(last, last_duration) = frames
            .last()
            .ok_or("the source video has no decoded frames")?;
        let time_us =
            |pts: i64| (pts as f64 * num as f64 / den as f64 * 1_000_000.0).round() as i64;
        let mut boundaries_us: Vec<_> = frames.iter().map(|(pts, _)| time_us(*pts)).collect();
        // The final *presented* picture can be earlier in decode order, so
        // its packet duration can disagree with the video track's endpoint.
        let track_end = stream_duration
            .filter(|duration| duration.is_finite() && *duration > 0.0)
            .map(|duration| boundaries_us[0] + (duration * 1_000_000.0).round() as i64)
            .filter(|end| *end > time_us(last));
        let previous_duration = frames.iter().rev().nth(1).map(|(pts, _)| last - pts);
        let packet_end = last_duration
            .filter(|duration| *duration > 0)
            .or(previous_duration)
            .filter(|duration| *duration > 0)
            .map(|duration| time_us(last + duration));
        boundaries_us.push(
            track_end
                .or(packet_end)
                .ok_or("could not read the duration of the final source frame")?,
        );
        if boundaries_us
            .windows(2)
            .any(|window| window[0] >= window[1])
        {
            return Err("source frame timestamps do not increase in presentation order".into());
        }
        Ok(Self { boundaries_us })
    }

    pub(super) fn count(&self) -> usize {
        self.boundaries_us.len() - 1
    }

    fn duration(&self, origin: usize) -> i64 {
        self.boundaries_us[origin + 1] - self.boundaries_us[origin]
    }

    pub(super) fn output(
        &self,
        dir: &Path,
        origins: &[usize],
        interval: &FrameInterval,
        trimmed: bool,
    ) -> Result<OutputClock, String> {
        let durations: Vec<_> = origins
            .iter()
            .map(|&origin| self.duration(origin))
            .collect();
        let mut end_us = 0;
        let starts: Vec<_> = durations
            .iter()
            .map(|duration| {
                let start = end_us;
                end_us += duration;
                start
            })
            .collect();
        let bitstream_filter = dir.join("section-packet-timing.txt");
        std::fs::write(
            &bitstream_filter,
            format!(
                "setts=ts={}:duration={}",
                schedule(&starts, 0),
                schedule(&durations, 0)
            ),
        )
        .map_err(|error| error.to_string())?;

        let boundaries = if trimmed {
            vec![interval.start, interval.out]
        } else {
            vec![0, interval.start, interval.out, self.count()]
        };
        let mut cursor = 0;
        let mut audio = Vec::new();
        for run in boundaries.windows(2).filter(|run| run[0] < run[1]) {
            let head = cursor;
            while origins.get(cursor).is_some_and(|origin| *origin < run[1]) {
                cursor += 1;
            }
            if cursor > head {
                audio.push(AudioRun {
                    start_us: self.boundaries_us[run[0]],
                    end_us: self.boundaries_us[run[1]],
                    duration_us: durations[head..cursor].iter().sum(),
                });
            }
        }
        if cursor != origins.len() || audio.is_empty() {
            return Err("could not match source audio to the section's output timing".into());
        }
        Ok(OutputClock {
            bitstream_filter,
            audio,
            end_us,
        })
    }
}

// A balanced FFmpeg expression avoids one evaluation per source frame. Use
// an affine expression for steady runs and keep the script off the argv.
fn schedule(values: &[i64], offset: usize) -> String {
    if values.len() == 1 {
        return values[0].to_string();
    }
    let step = values[1] - values[0];
    if values.windows(2).all(|pair| pair[1] - pair[0] == step) {
        if step == 0 {
            return values[0].to_string();
        }
        return format!("{}+(N-{offset})*{step}", values[0]);
    }
    let half = values.len() / 2;
    let split = half + offset;
    format!(
        "if(lt(N\\,{split})\\,{}\\,{})",
        schedule(&values[..half], offset),
        schedule(&values[half..], split)
    )
}

struct AudioRun {
    start_us: i64,
    end_us: i64,
    duration_us: i64,
}

pub(super) struct OutputClock {
    pub(super) bitstream_filter: PathBuf,
    audio: Vec<AudioRun>,
    end_us: i64,
}

pub(super) fn video_args(filter: &str) -> [&str; 8] {
    [
        "-bf",
        "0",
        "-enc_time_base",
        "1:1000000",
        "-/bsf:v",
        filter,
        "-video_track_timescale",
        "1000000",
    ]
}

fn seconds(us: i64) -> String {
    format!("{:.6}", us as f64 / 1_000_000.0)
}

impl OutputClock {
    pub(super) fn mux_audio(
        &self,
        video: &Path,
        source: &Path,
        trim: Option<Trim>,
        out: &Path,
    ) -> Result<(), String> {
        let mut args = vec!["-i".into(), video.to_string_lossy().into_owned()];
        args.extend(section_input_args(source, trim));
        let count = self.audio.len();
        let audio_end = self.audio.iter().map(|run| run.end_us).max().unwrap();
        let mut filter = format!(
            "[1:a:0]aresample=async=1:first_pts=0,apad=whole_dur={}",
            seconds(audio_end)
        );
        if count > 1 {
            filter.push_str(&format!(",asplit={count}"));
        }
        for i in 0..count {
            filter.push_str(&format!("[asrc{i}]"));
        }
        for (i, run) in self.audio.iter().enumerate() {
            let duration = seconds(run.duration_us);
            filter.push_str(&format!(
                ";[asrc{i}]atrim=start={}:end={},asetpts=PTS-STARTPTS,apad,atrim=duration={duration}[a{i}]",
                seconds(run.start_us), seconds(run.end_us)
            ));
        }
        if count > 1 {
            filter.push(';');
            for i in 0..count {
                filter.push_str(&format!("[a{i}]"));
            }
            filter.push_str(&format!("concat=n={count}:v=0:a=1[sectionAudio]"));
        }
        args.extend([
            "-filter_complex".into(),
            filter,
            "-map".into(),
            "0:v:0".into(),
            "-map".into(),
            if count > 1 {
                "[sectionAudio]".into()
            } else {
                "[a0]".into()
            },
            "-c:v".into(),
            "copy".into(),
            "-c:a".into(),
            "aac".into(),
            "-t".into(),
            seconds(self.end_us),
            "-movflags".into(),
            "+faststart".into(),
            out.to_string_lossy().into_owned(),
        ]);
        ff(&args.iter().map(String::as_str).collect::<Vec<_>>())
    }
}
