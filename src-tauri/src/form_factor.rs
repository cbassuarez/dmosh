//! Is this machine a laptop? Asked of the OS, not guessed:
//! - Linux: SMBIOS chassis type (/sys/class/dmi/id/chassis_type), then a *system* battery
//!   in /sys/class/power_supply (scope != "Device", which excludes mice/headsets).
//! - macOS: `pmset -g batt` lists an "InternalBattery" only on portables.
//! - Windows: GetSystemPowerStatus reports BatteryFlag 128 when there is no system battery.
//! No dependencies. Exposed to the webview as the `form_factor` command.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FormFactor { Laptop, Desktop, Unknown }

impl FormFactor {
    pub fn as_str(self) -> &'static str {
        match self { FormFactor::Laptop => "laptop", FormFactor::Desktop => "desktop", FormFactor::Unknown => "unknown" }
    }
}

/// SMBIOS 3.x system enclosure types.
pub fn classify_chassis(code: u32) -> FormFactor {
    match code {
        8 | 9 | 10 | 11 | 14 | 30 | 31 | 32 => FormFactor::Laptop, // portable, laptop, notebook, hand held, sub notebook, tablet, convertible, detachable
        3 | 4 | 5 | 6 | 7 | 13 | 15 | 16 | 17 | 23 | 24 | 34 | 35 | 36 => FormFactor::Desktop, // desktop … tower, all-in-one, rack, mini/stick PC
        _ => FormFactor::Unknown, // 1 Other / 2 Unknown (VMs, some boards)
    }
}

/// Linux detection against a sysfs root ("/sys" in production; a fixture in tests).
pub fn detect_linux(sys: &std::path::Path) -> FormFactor {
    let chassis = std::fs::read_to_string(sys.join("class/dmi/id/chassis_type"))
        .ok().and_then(|s| s.trim().parse::<u32>().ok()).map(classify_chassis).unwrap_or(FormFactor::Unknown);
    if chassis == FormFactor::Laptop { return FormFactor::Laptop }
    if has_system_battery(sys) { return FormFactor::Laptop }
    chassis
}

fn has_system_battery(sys: &std::path::Path) -> bool {
    let Ok(dir) = std::fs::read_dir(sys.join("class/power_supply")) else { return false };
    dir.flatten().any(|e| {
        let p = e.path();
        let read = |f: &str| std::fs::read_to_string(p.join(f)).map(|s| s.trim().to_string()).ok();
        read("type").as_deref() == Some("Battery") && read("scope").as_deref() != Some("Device")
    })
}

#[cfg(target_os = "linux")]
pub fn detect() -> FormFactor { detect_linux(std::path::Path::new("/sys")) }

#[cfg(target_os = "macos")]
pub fn detect() -> FormFactor {
    match std::process::Command::new("/usr/bin/pmset").args(["-g", "batt"]).output() {
        Ok(o) if o.status.success() => {
            if String::from_utf8_lossy(&o.stdout).contains("InternalBattery") { FormFactor::Laptop } else { FormFactor::Desktop }
        }
        _ => FormFactor::Unknown,
    }
}

#[cfg(windows)]
pub fn detect() -> FormFactor {
    #[repr(C)]
    struct SystemPowerStatus { ac_line_status: u8, battery_flag: u8, battery_life_percent: u8, system_status_flag: u8, battery_life_time: u32, battery_full_life_time: u32 }
    #[link(name = "kernel32")]
    extern "system" { fn GetSystemPowerStatus(status: *mut SystemPowerStatus) -> i32; }
    let mut s = SystemPowerStatus { ac_line_status: 0, battery_flag: 0, battery_life_percent: 0, system_status_flag: 0, battery_life_time: 0, battery_full_life_time: 0 };
    if unsafe { GetSystemPowerStatus(&mut s) } == 0 { return FormFactor::Unknown }
    match s.battery_flag { 128 => FormFactor::Desktop, 255 => FormFactor::Unknown, _ => FormFactor::Laptop }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
pub fn detect() -> FormFactor { FormFactor::Unknown }

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    fn sys(chassis: Option<&str>, supplies: &[(&str, &str, Option<&str>)]) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!("ff-{}-{:?}", std::process::id(), std::thread::current().id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("class/dmi/id")).unwrap();
        fs::create_dir_all(root.join("class/power_supply")).unwrap();
        if let Some(c) = chassis { fs::write(root.join("class/dmi/id/chassis_type"), format!("{c}\n")).unwrap() }
        for (name, ty, scope) in supplies {
            let d = root.join("class/power_supply").join(name);
            fs::create_dir_all(&d).unwrap();
            fs::write(d.join("type"), format!("{ty}\n")).unwrap();
            if let Some(s) = scope { fs::write(d.join("scope"), format!("{s}\n")).unwrap() }
        }
        root
    }
    #[test] fn notebook_chassis() { assert_eq!(detect_linux(&sys(Some("10"), &[("AC", "Mains", None)])), FormFactor::Laptop) }
    #[test] fn tower_no_battery() { assert_eq!(detect_linux(&sys(Some("3"), &[])), FormFactor::Desktop) }
    #[test] fn tower_with_wireless_mouse_battery() { assert_eq!(detect_linux(&sys(Some("3"), &[("hidpp_battery_0", "Battery", Some("Device"))])), FormFactor::Desktop) }
    #[test] fn vm_other_chassis_no_battery() { assert_eq!(detect_linux(&sys(Some("1"), &[])), FormFactor::Unknown) }
    #[test] fn other_chassis_with_system_battery() { assert_eq!(detect_linux(&sys(Some("1"), &[("BAT0", "Battery", None)])), FormFactor::Laptop) }
    #[test] fn no_dmi_at_all() { assert_eq!(detect_linux(&sys(None, &[])), FormFactor::Unknown) }
    #[test] fn convertible() { assert_eq!(detect_linux(&sys(Some("31"), &[])), FormFactor::Laptop) }
    #[test] fn all_in_one() { assert_eq!(detect_linux(&sys(Some("13"), &[])), FormFactor::Desktop) }
}
