//! A finite native Dock introduction. PNG frames are embedded, never written
//! into the signed bundle. The bank is `DMOSHDK1`, u32-LE count, u32-LE fps,
//! followed by count repetitions of u32-LE PNG length and PNG bytes.
//!
//! At most one main-thread callback is pending. The frame is selected when
//! that callback actually executes, so a busy main thread skips late frames.
//! After the introduction the Dock is static. Reduced motion cancels the
//! introduction immediately; the resting image is the raw transparent bundle
//! artwork. A static Dock tile plug-in also supplies it while the app is closed.

pub fn install(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    native::install(app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

pub fn shutdown(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    native::shutdown(app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Optional explicit replay hook for native acceptance or an About action.
/// No preferences or automatic idle/repeated motion are installed.
#[allow(dead_code)]
pub fn replay(app: &tauri::AppHandle) -> bool {
    #[cfg(target_os = "macos")]
    return native::replay(app);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        false
    }
}

#[cfg(any(target_os = "macos", test))]
mod bank {
    use std::{ops::Range, time::Duration};

    pub struct MotionBank {
        pub bytes: &'static [u8],
        pub frames: Vec<Range<usize>>,
        pub fps: u32,
    }

    pub fn parse(bytes: &'static [u8]) -> Option<MotionBank> {
        if bytes.len() > 64 * 1024 * 1024 || bytes.get(..8)? != b"DMOSHDK1" {
            return None;
        }
        let mut cursor = 8_usize;
        let mut read_u32 = || {
            let end = cursor.checked_add(4)?;
            let value = u32::from_le_bytes(bytes.get(cursor..end)?.try_into().ok()?);
            cursor = end;
            Some(value)
        };
        let count = read_u32()? as usize;
        let fps = read_u32()?;
        if !(1..=240).contains(&count) || !(1..=60).contains(&fps) || count > fps as usize * 10 {
            return None;
        }
        let mut frames = Vec::with_capacity(count);
        for _ in 0..count {
            let length_end = cursor.checked_add(4)?;
            let length =
                u32::from_le_bytes(bytes.get(cursor..length_end)?.try_into().ok()?) as usize;
            if !(33..=16 * 1024 * 1024).contains(&length) {
                return None;
            }
            cursor = length_end;
            let end = cursor.checked_add(length)?;
            if end > bytes.len()
                || bytes.get(cursor..cursor + 8)? != b"\x89PNG\r\n\x1a\n"
                || bytes.get(cursor + 12..cursor + 16)? != b"IHDR"
                || bytes.get(cursor + 16..cursor + 20)? != 256_u32.to_be_bytes()
                || bytes.get(cursor + 20..cursor + 24)? != 256_u32.to_be_bytes()
            {
                return None;
            }
            frames.push(cursor..end);
            cursor = end;
        }
        if cursor != bytes.len() {
            return None;
        }
        Some(MotionBank { bytes, frames, fps })
    }

    /// None means the finite introduction is over, including after a stall.
    pub fn frame_at(elapsed: Duration, fps: u32, count: usize) -> Option<usize> {
        let index = elapsed.as_nanos().saturating_mul(u128::from(fps)) / 1_000_000_000;
        (index < count as u128).then_some(index as usize)
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        fn fixture(count: u32, fps: u32) -> Vec<u8> {
            let mut bytes = b"DMOSHDK1".to_vec();
            bytes.extend(count.to_le_bytes());
            bytes.extend(fps.to_le_bytes());
            let mut png = vec![0; 33];
            png[..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
            png[12..16].copy_from_slice(b"IHDR");
            png[16..20].copy_from_slice(&256_u32.to_be_bytes());
            png[20..24].copy_from_slice(&256_u32.to_be_bytes());
            for _ in 0..count {
                bytes.extend(33_u32.to_le_bytes());
                bytes.extend(&png);
            }
            bytes
        }
        fn parse_owned(bytes: Vec<u8>) -> Option<MotionBank> {
            parse(Box::leak(bytes.into_boxed_slice()))
        }
        #[test]
        fn rejects_truncated_oversized_and_ambiguous_banks() {
            let valid = parse_owned(fixture(60, 24)).expect("valid bank structure");
            assert_eq!(valid.fps, 24);
            assert_eq!(valid.frames.len(), 60);
            assert_eq!(
                &valid.bytes[valid.frames[0].start..valid.frames[0].start + 8],
                b"\x89PNG\r\n\x1a\n"
            );
            let mut truncated = fixture(2, 24);
            truncated.pop();
            assert!(parse_owned(truncated).is_none());
            assert!(parse_owned(fixture(0, 24)).is_none());
            assert!(parse_owned(fixture(1, 0)).is_none());
            assert!(parse_owned(fixture(1, 61)).is_none());
            let mut trailing = fixture(1, 24);
            trailing.push(0);
            assert!(parse_owned(trailing).is_none());
            let mut oversized = fixture(1, 24);
            oversized[16..20].copy_from_slice(&u32::MAX.to_le_bytes());
            assert!(parse_owned(oversized).is_none());
            let mut invalid_png = fixture(1, 24);
            invalid_png[20] = 0;
            assert!(parse_owned(invalid_png).is_none());
            let mut huge_dimensions = fixture(1, 24);
            huge_dimensions[36..40].copy_from_slice(&u32::MAX.to_be_bytes());
            assert!(parse_owned(huge_dimensions).is_none());
            assert!(parse_owned(fixture(240, 1)).is_none());
        }
        #[test]
        fn skips_late_frames_and_stops_at_the_exact_end() {
            assert_eq!(frame_at(Duration::ZERO, 24, 60), Some(0));
            assert_eq!(frame_at(Duration::from_millis(1250), 24, 60), Some(30));
            assert_eq!(frame_at(Duration::from_millis(2499), 24, 60), Some(59));
            assert_eq!(frame_at(Duration::from_millis(2500), 24, 60), None);
            assert_eq!(frame_at(Duration::from_secs(600), 24, 60), None);
        }
    }
}

// Callback ownership and final-still/replay requests share one mutex. A
// deadline cannot fall between observing an executing callback and releasing
// its ownership: either that callback hands off Finish, or the worker claims
// the next callback itself. Replays coalesce to the latest generation.
#[cfg(any(target_os = "macos", test))]
mod dispatch {
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum Action {
        Start(u64),
        Finish(u64),
    }

    #[derive(Default)]
    pub struct Queue {
        generation: u64,
        active: bool,
        closed: bool,
        pending: bool,
        replay: Option<u64>,
        finish: Option<u64>,
    }
    impl Queue {
        pub fn active_generation(&self) -> Option<u64> {
            (!self.closed && self.active).then_some(self.generation)
        }
        pub fn is_current(&self, generation: u64) -> bool {
            self.active_generation() == Some(generation)
        }
        pub fn request_replay(&mut self) -> Result<Option<Action>, ()> {
            if self.closed {
                return Err(());
            }
            self.generation = self.generation.wrapping_add(1).max(1);
            self.active = true;
            self.replay = Some(self.generation);
            self.finish = None;
            if self.pending {
                Ok(None)
            } else {
                self.pending = true;
                Ok(self.next_request())
            }
        }
        /// True grants the caller ownership of exactly one native callback.
        /// A final-still request survives an already-executing callback.
        pub fn request_frame(&mut self, generation: u64, finished: bool) -> bool {
            if !self.is_current(generation) {
                return false;
            }
            if finished {
                self.finish = Some(generation);
            }
            if self.pending {
                false
            } else {
                self.pending = true;
                true
            }
        }
        pub fn finish_animation(&mut self, generation: u64) {
            if self.is_current(generation) {
                self.active = false;
                self.finish = None;
            }
        }
        fn next_request(&mut self) -> Option<Action> {
            if let Some(generation) = self.replay.take() {
                return Some(Action::Start(generation));
            }
            self.finish.take().and_then(|generation| {
                self.is_current(generation)
                    .then_some(Action::Finish(generation))
            })
        }
        /// Keep callback ownership for the handoff, or release it atomically.
        pub fn after_callback(&mut self) -> Option<Action> {
            let next = if self.closed {
                None
            } else {
                self.next_request()
            };
            self.pending = next.is_some();
            next
        }
        pub fn cancel(&mut self) {
            self.active = false;
            self.pending = false;
            self.replay = None;
            self.finish = None;
        }
        pub fn close(&mut self) {
            self.closed = true;
            self.cancel();
        }
    }

    #[cfg(test)]
    mod tests {
        use super::{Action, Queue};
        fn start(queue: &mut Queue) -> u64 {
            match queue.request_replay() {
                Ok(Some(Action::Start(generation))) => generation,
                _ => panic!("initial replay must own a start callback"),
            }
        }
        #[test]
        fn deadline_during_an_executing_callback_is_handed_off() {
            let mut queue = Queue::default();
            let generation = start(&mut queue);
            // The first callback may have sampled a pre-deadline frame before
            // decoding stalls. The worker reaches the deadline meanwhile.
            assert!(!queue.request_frame(generation, true));
            assert_eq!(queue.after_callback(), Some(Action::Finish(generation)));
            assert!(queue.pending);
            queue.finish_animation(generation);
            assert_eq!(queue.after_callback(), None);
            assert!(!queue.pending);
            assert!(!queue.is_current(generation));
        }
        #[test]
        fn deadline_after_callback_release_claims_the_next_callback() {
            let mut queue = Queue::default();
            let generation = start(&mut queue);
            assert_eq!(queue.after_callback(), None);
            assert!(queue.request_frame(generation, true));
            queue.finish_animation(generation);
            assert_eq!(queue.after_callback(), None);
            assert!(!queue.pending);
        }
        #[test]
        fn repeated_replays_coalesce_and_invalidate_the_old_worker() {
            let mut queue = Queue::default();
            let original = start(&mut queue);
            for _ in 0..100 {
                assert_eq!(queue.request_replay(), Ok(None));
            }
            assert!(!queue.is_current(original));
            assert!(!queue.request_frame(original, true));
            assert_eq!(queue.after_callback(), Some(Action::Start(original + 100)));
            assert!(queue.pending);
            assert_eq!(queue.after_callback(), None);
            assert!(!queue.pending);
            assert!(queue.is_current(original + 100));
        }
        #[test]
        fn replay_wins_over_an_old_deadline_without_losing_ownership() {
            let mut queue = Queue::default();
            let original = start(&mut queue);
            assert!(!queue.request_frame(original, true));
            assert_eq!(queue.request_replay(), Ok(None));
            assert_eq!(queue.after_callback(), Some(Action::Start(original + 1)));
            // A late finish from the old worker cannot overwrite the replay.
            queue.finish_animation(original);
            assert!(queue.is_current(original + 1));
            assert_eq!(queue.after_callback(), None);
        }
        #[test]
        fn a_failed_handoff_can_return_to_still_and_accept_a_later_replay() {
            let mut queue = Queue::default();
            let generation = start(&mut queue);
            assert_eq!(queue.request_replay(), Ok(None));
            queue.cancel();
            assert_eq!(queue.active_generation(), None);
            assert_eq!(queue.after_callback(), None);
            assert_eq!(
                queue.request_replay(),
                Ok(Some(Action::Start(generation + 2)))
            );
        }
        #[test]
        fn shutdown_cancels_pending_replay_and_completion() {
            let mut queue = Queue::default();
            let generation = start(&mut queue);
            assert_eq!(queue.request_replay(), Ok(None));
            queue.close();
            assert_eq!(queue.after_callback(), None);
            assert!(!queue.request_frame(generation, true));
            assert_eq!(queue.request_replay(), Err(()));
            assert!(!queue.pending);
        }
    }
}

#[cfg(target_os = "macos")]
mod native {
    use super::{
        bank::{frame_at, parse, MotionBank},
        dispatch::{Action, Queue},
    };
    use objc2::{
        rc::{autoreleasepool, Retained},
        AllocAnyThread, MainThreadMarker,
    };
    use objc2_app_kit::{NSApplication, NSImage, NSWorkspace};
    use objc2_foundation::{NSData, NSSize};
    use std::{
        cell::RefCell,
        fs::{File, OpenOptions},
        io::Write,
        path::PathBuf,
        sync::{Arc, Mutex, MutexGuard},
        thread,
        time::{Duration, Instant},
    };
    use tauri::Manager;

    const MOTION: &[u8] = include_bytes!("../../assets/brand/dock-motion.bin");
    const STILL: &[u8] = include_bytes!("../../assets/brand/dock-still.png");
    const ICON: &[u8] = include_bytes!("../icons/icon.icns");

    #[derive(Default)]
    struct Control {
        queue: Mutex<Queue>,
    }
    impl Control {
        fn queue(&self) -> MutexGuard<'_, Queue> {
            self.queue
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
        }
        fn is_current(&self, generation: u64) -> bool {
            self.queue().is_current(generation)
        }
    }
    struct Runtime(Arc<Control>);
    #[derive(Default)]
    struct Images {
        initialized: bool,
        bundled: bool,
        original: Option<Retained<NSImage>>,
        still: Option<Retained<NSImage>>,
        trace: Option<Trace>,
        started: Option<Instant>,
    }
    thread_local! { static IMAGES: RefCell<Images> = RefCell::new(Images::default()); }

    // Explicit opt-in native readback for acceptance. Only generated icon data
    // and frame numbers are written, and only into an existing /private/tmp dir.
    #[derive(Clone)]
    struct Trace {
        directory: PathBuf,
        log: Arc<Mutex<File>>,
    }
    impl Trace {
        fn open() -> Option<Self> {
            use std::os::unix::fs::OpenOptionsExt;
            let directory =
                std::fs::canonicalize(std::env::var_os("DMOSH_DOCK_CAPTURE_DIR")?).ok()?;
            if !directory.is_dir() || !directory.starts_with("/private/tmp") {
                return None;
            }
            let log = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(directory.join("dock-events.log"))
                .ok()?;
            Some(Self {
                directory,
                log: Arc::new(Mutex::new(log)),
            })
        }
        fn record(&self, label: &str, elapsed: Duration, snapshot: bool, mtm: MainThreadMarker) {
            if let Ok(mut log) = self.log.lock() {
                let _ = writeln!(log, "{label} {}ms", elapsed.as_millis());
            }
            if !snapshot {
                return;
            }
            let app = NSApplication::sharedApplication(mtm);
            if let Some(data) = app
                .applicationIconImage()
                .and_then(|image| image.TIFFRepresentation())
            {
                use std::os::unix::fs::OpenOptionsExt;
                if let Ok(mut file) = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .mode(0o600)
                    .open(self.directory.join(format!("{label}.tiff")))
                {
                    let _ = file.write_all(&data.to_vec());
                }
            }
        }
    }

    fn image(bytes: &[u8]) -> Option<Retained<NSImage>> {
        let image = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(bytes))?;
        // A 256px representation is a 128pt Retina Dock icon. PNG density
        // metadata must not make AppKit inflate it into a large soft bitmap.
        image.setSize(NSSize::new(128.0, 128.0));
        Some(image)
    }
    fn on_main(
        app: &tauri::AppHandle,
        callback: impl FnOnce(MainThreadMarker) + Send + 'static,
    ) -> bool {
        if let Some(mtm) = MainThreadMarker::new() {
            callback(mtm);
            true
        } else {
            app.run_on_main_thread(move || {
                if let Some(mtm) = MainThreadMarker::new() {
                    callback(mtm);
                }
            })
            .is_ok()
        }
    }
    fn initialize(mtm: MainThreadMarker) {
        let initialized = IMAGES.with(|slot| slot.borrow().initialized);
        if initialized {
            return;
        }
        let original = NSApplication::sharedApplication(mtm).applicationIconImage();
        // Decode the source ICNS directly. NSApplication's system-rendered
        // default may already have a macOS26 background plate baked into it.
        let still = image(ICON).or_else(|| image(STILL));
        let bundled = std::env::current_exe()
            .ok()
            .and_then(|path| {
                path.parent()
                    .map(|parent| parent.ends_with("Contents/MacOS"))
            })
            .unwrap_or(false);
        IMAGES.with(|slot| {
            *slot.borrow_mut() = Images {
                initialized: true,
                bundled,
                original,
                still,
                trace: Trace::open(),
                started: Some(Instant::now()),
            }
        });
        trace("original", Duration::ZERO, true, mtm);
    }
    fn reduced_motion() -> bool {
        // Acceptance can force the quiet path without changing a user's OS
        // preference. This override can never disable the system preference.
        std::env::var("DMOSH_DOCK_REDUCE_MOTION").ok().as_deref() == Some("1")
            || NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion()
    }
    fn trace(label: &str, elapsed: Duration, snapshot: bool, mtm: MainThreadMarker) {
        let trace = IMAGES.with(|slot| slot.borrow().trace.clone());
        if let Some(trace) = trace {
            trace.record(label, elapsed, snapshot, mtm);
        }
    }
    fn show_still(mtm: MainThreadMarker, label: &str, elapsed: Duration) {
        let still = IMAGES.with(|slot| {
            let images = slot.borrow();
            if images.bundled {
                images.still.clone().or_else(|| images.original.clone())
            } else {
                images.original.clone().or_else(|| images.still.clone())
            }
        });
        // Setting nil asks IconServices to reconstruct the default, which
        // adds an opaque plate on macOS26. Submit the raw multi-resolution
        // artwork instead. The static Dock tile plug-in takes over after exit;
        // the signed bundle and the user's Finder icon remain untouched.
        unsafe {
            NSApplication::sharedApplication(mtm).setApplicationIconImage(still.as_deref());
        }
        trace(label, elapsed, true, mtm);
    }
    fn present(
        control: &Control,
        generation: u64,
        bank: &MotionBank,
        start: Instant,
        mtm: MainThreadMarker,
    ) {
        if !control.is_current(generation) {
            return;
        }
        let elapsed = start.elapsed();
        let reduced = reduced_motion();
        let frame = frame_at(elapsed, bank.fps, bank.frames.len());
        if reduced || frame.is_none() {
            show_still(
                mtm,
                if reduced { "reduced-motion" } else { "still" },
                elapsed,
            );
            control.queue().finish_animation(generation);
            return;
        }
        if let Some(index) = frame {
            if let Some(icon) = image(&bank.bytes[bank.frames[index].clone()]) {
                // SAFETY: live image, native main thread. NSApplication retains
                // it; earlier frame images are released rather than accumulated.
                unsafe {
                    NSApplication::sharedApplication(mtm).setApplicationIconImage(Some(&icon));
                }
                trace(
                    &format!("frame-{index:03}"),
                    elapsed,
                    index == 0 || index == bank.frames.len() / 2,
                    mtm,
                );
            } else {
                show_still(mtm, "invalid-frame", elapsed);
                control.queue().finish_animation(generation);
            }
        }
    }
    enum Callback {
        Start(u64),
        Frame {
            generation: u64,
            bank: Arc<MotionBank>,
            start: Instant,
        },
        Finish(u64),
    }
    impl From<Action> for Callback {
        fn from(action: Action) -> Self {
            match action {
                Action::Start(generation) => Self::Start(generation),
                Action::Finish(generation) => Self::Finish(generation),
            }
        }
    }

    fn elapsed() -> Duration {
        IMAGES.with(|slot| {
            slot.borrow()
                .started
                .map(|start| start.elapsed())
                .unwrap_or_default()
        })
    }
    fn finish(control: &Control, generation: u64, mtm: MainThreadMarker) {
        if control.is_current(generation) {
            show_still(mtm, "still", elapsed());
            control.queue().finish_animation(generation);
        }
    }

    fn start_animation(
        app: &tauri::AppHandle,
        control: &Arc<Control>,
        generation: u64,
        mtm: MainThreadMarker,
    ) {
        if !control.is_current(generation) {
            return;
        }
        initialize(mtm);
        if reduced_motion() {
            show_still(mtm, "reduced-motion", Duration::ZERO);
            control.queue().finish_animation(generation);
            return;
        }
        let Some(bank) = parse(MOTION) else {
            show_still(mtm, "invalid-bank", Duration::ZERO);
            control.queue().finish_animation(generation);
            return;
        };
        let bank = Arc::new(bank);
        let start = Instant::now();
        IMAGES.with(|slot| slot.borrow_mut().started = Some(start));
        present(control, generation, &bank, start, mtm);
        if !control.is_current(generation) {
            return;
        }
        let worker_control = control.clone();
        let app_handle = app.clone();
        let worker = thread::Builder::new()
            .name("dmosh-dock-intro".into())
            .spawn(move || {
                let fps = u64::from(bank.fps);
                let interval = Duration::from_nanos((1_000_000_000 + fps - 1) / fps);
                while worker_control.is_current(generation) {
                    // Anchor wakes to the intro's clock instead of accumulating
                    // callback/scheduler drift. No worker survives its deadline.
                    let remainder = start.elapsed().as_nanos() % interval.as_nanos();
                    thread::sleep(interval.saturating_sub(Duration::from_nanos(remainder as u64)));
                    let finished = frame_at(start.elapsed(), bank.fps, bank.frames.len()).is_none();
                    let owns_callback = worker_control.queue().request_frame(generation, finished);
                    if owns_callback {
                        let callback = Callback::Frame {
                            generation,
                            bank: bank.clone(),
                            start,
                        };
                        if !dispatch_callback(&app_handle, worker_control.clone(), callback) {
                            break;
                        }
                    }
                    // If another callback owns the queue, its tail consumes
                    // the generation-tagged final-still request before releasing
                    // ownership. It may have sampled a frame before the deadline.
                    if finished {
                        break;
                    }
                }
            });
        if worker.is_err() {
            show_still(mtm, "timer-unavailable", start.elapsed());
            control.queue().finish_animation(generation);
        }
    }

    fn dispatch_callback(
        app: &tauri::AppHandle,
        control: Arc<Control>,
        callback: Callback,
    ) -> bool {
        let app_handle = app.clone();
        let failure_control = control.clone();
        let accepted = on_main(app, move |mtm| {
            autoreleasepool(|_| {
                match callback {
                    Callback::Start(generation) => {
                        start_animation(&app_handle, &control, generation, mtm)
                    }
                    Callback::Frame {
                        generation,
                        bank,
                        start,
                    } => present(&control, generation, &bank, start, mtm),
                    Callback::Finish(generation) => finish(&control, generation, mtm),
                }
                let next = control.queue().after_callback();
                if let Some(next) = next {
                    // Tauri executes run_on_main_thread inline on the main
                    // thread. Post the handoff from a short-lived non-main
                    // thread so reentrant Replay never creates recursive callbacks.
                    let next_control = control.clone();
                    let fallback_control = control.clone();
                    let handoff = thread::Builder::new()
                        .name("dmosh-dock-handoff".into())
                        .spawn(move || {
                            dispatch_callback(&app_handle, next_control, next.into());
                        });
                    if handoff.is_err() {
                        // Resource exhaustion must leave a quiet icon, not a
                        // pending ownership flag or an unbounded retry timer.
                        let active = fallback_control.queue().active_generation();
                        if active.is_some() {
                            show_still(mtm, "timer-unavailable", elapsed());
                            fallback_control.queue().cancel();
                        }
                    }
                }
            });
        });
        if !accepted {
            // The event loop is closing; no native callback can be delivered.
            failure_control.queue().close();
        }
        accepted
    }

    pub fn install(app: &tauri::AppHandle) {
        if app.try_state::<Runtime>().is_some() {
            return;
        }
        if app.manage(Runtime(Arc::new(Control::default()))) {
            replay(app);
        }
    }
    pub fn replay(app: &tauri::AppHandle) -> bool {
        let Some(runtime) = app.try_state::<Runtime>() else {
            return false;
        };
        let control = runtime.0.clone();
        let request = control.queue().request_replay();
        match request {
            Ok(Some(action)) => dispatch_callback(app, control, action.into()),
            Ok(None) => true, // Coalesced; the current callback will hand it off.
            Err(()) => false,
        }
    }
    pub fn shutdown(app: &tauri::AppHandle) {
        if let Some(runtime) = app.try_state::<Runtime>() {
            runtime.0.queue().close();
        }
        on_main(app, |mtm| {
            autoreleasepool(|_| {
                let (resting, trace, elapsed) = IMAGES.with(|slot| {
                    let mut images = slot.borrow_mut();
                    let original = images.original.take();
                    let still = images.still.take();
                    let resting = if images.bundled {
                        still.or(original)
                    } else {
                        original.or(still)
                    };
                    let trace = images.trace.take();
                    let elapsed = images
                        .started
                        .map(|start| start.elapsed())
                        .unwrap_or_default();
                    *images = Images::default();
                    (resting, trace, elapsed)
                });
                // SAFETY: Cocoa main thread; preserve the transparent source
                // while the static Dock tile plug-in takes over after exit.
                unsafe {
                    NSApplication::sharedApplication(mtm)
                        .setApplicationIconImage(resting.as_deref());
                }
                if let Some(trace) = trace {
                    trace.record("restored", elapsed, true, mtm);
                }
            })
        });
    }
}
