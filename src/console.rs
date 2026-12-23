//! `--console`: pages send their console output and errors here, and live-serve prints them, one entry
//! after `[iPhone · Safari 18.4]`, so a phone's console can be read in the terminal or the editor.
//!
//! What pages send is anyone's text: whoever can open a page can send it. So control characters are
//! dropped (no terminal escape codes), lines after an entry's first are indented (none can pass for one
//! of live-serve's own, which editors read), and a page that floods has the rest of its second skipped.

use std::time::{Duration, Instant};

use axum::extract::ws::{Message, WebSocket};
use tokio::sync::mpsc;

/// The page's side of it.
pub const SCRIPT: &str = include_str!("console.js");

/// Loads it, first thing in a page.
pub const SCRIPT_TAG: &str = r#"<script src="/__live/console.js"></script>"#;

/// The longest message taken, in bytes: more than the script sends (about 4,000 characters).
pub const MAX_MESSAGE: usize = 32 * 1024;

/// Messages printed for one page in a second.
const MAX_PER_SECOND: u32 = 100;

/// Prints what the page on `socket` sends, through `out`, until it goes. When whoever reads `out` falls
/// behind, entries are dropped rather than kept in memory.
pub async fn receive(mut socket: WebSocket, label: String, out: mpsc::Sender<String>) {
    let mut second = Instant::now();
    let (mut taken, mut skipped) = (0, 0u32);
    while let Some(Ok(message)) = socket.recv().await {
        let Message::Text(text) = message else { continue };
        if second.elapsed() >= Duration::from_secs(1) {
            if skipped > 0 {
                let _ = out.try_send(format!("[{label}] … {skipped} more messages skipped"));
            }
            (second, taken, skipped) = (Instant::now(), 0, 0);
        }
        if taken >= MAX_PER_SECOND {
            skipped = skipped.saturating_add(1);
            continue;
        }
        if let Some(entry) = entry(&label, &text) {
            taken += 1;
            let _ = out.try_send(entry);
        }
    }
    if skipped > 0 {
        let _ = out.try_send(format!("[{label}] … {skipped} more messages skipped"));
    }
}

/// The text to print for a message: a letter for what it is, then the text. None for one it does not know.
fn entry(label: &str, message: &str) -> Option<String> {
    let mut chars = message.chars();
    let kind = match chars.next()? {
        'o' => "opened",
        'l' => "log:",
        'i' => "info:",
        'w' => "warning:",
        'e' => "error:",
        'd' => "debug:",
        _ => return None,
    };
    let mut entry = format!("[{label}] {kind} ");
    for c in chars.as_str().chars() {
        match c {
            '\n' => entry.push_str("\n    "),
            '\t' => entry.push(' '),
            // Direction overrides would show the text in another order than it is.
            '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{2028}' | '\u{2029}' => {}
            c if c.is_control() => {}
            c => entry.push(c),
        }
    }
    Some(entry)
}

/// "Android · Chrome 141", "iPhone · Safari 18.4", "Windows · Edge 141" from a user agent.
pub fn device_label(ua: &str) -> String {
    let device = if ua.contains("iPhone") {
        "iPhone"
    } else if ua.contains("iPad") || (ua.contains("Macintosh") && ua.contains("Mobile/")) {
        "iPad"
    } else if ua.contains("Android") {
        if ua.contains("Mobile") { "Android phone" } else { "Android tablet" }
    } else if ua.contains("Windows") {
        "Windows"
    } else if ua.contains("Mac OS X") {
        "Mac"
    } else if ua.contains("CrOS") {
        "ChromeOS"
    } else if ua.contains("Linux") {
        "Linux"
    } else {
        "unknown device"
    };
    // Order matters: Edge, Opera and Samsung Internet also say Chrome, and Chrome also says Safari.
    let browsers = [
        ("EdgiOS/", "Edge"),
        ("Edg/", "Edge"),
        ("OPR/", "Opera"),
        ("SamsungBrowser/", "Samsung Internet"),
        ("FxiOS/", "Firefox"),
        ("Firefox/", "Firefox"),
        ("CriOS/", "Chrome"),
        ("Chrome/", "Chrome"),
        ("Version/", "Safari"),
    ];
    let browser = browsers.iter().find_map(|(token, name)| {
        let at = ua.find(token)? + token.len();
        let version: String = ua[at..].chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
        let short = version.split('.').take(if *name == "Safari" { 2 } else { 1 }).collect::<Vec<_>>().join(".");
        Some(if short.is_empty() { name.to_string() } else { format!("{name} {short}") })
    });
    // Apps that open links in a browser of their own (a web view): they behave unlike the real browser
    // (no tabs, their own toolbar, scripts of their own), so the label says it. WeChat's MicroMessenger before Messenger, Messenger before Facebook.
    let apps = [
        ("Zalo", "Zalo"),
        ("MicroMessenger", "WeChat"),
        ("Messenger", "Messenger"),
        ("FBAN/", "Facebook"),
        ("FBAV/", "Facebook"),
        ("FB_IAB", "Facebook"),
        ("Instagram", "Instagram"),
        ("Threads", "Threads"),
        ("musical_ly", "TikTok"),
        ("BytedanceWebview", "TikTok"),
        ("TikTok", "TikTok"),
        ("Line/", "LINE"),
        ("Telegram", "Telegram"),
        ("Snapchat", "Snapchat"),
        ("Twitter", "X"),
        ("LinkedInApp", "LinkedIn"),
        ("Pinterest", "Pinterest"),
        ("GSA/", "Google app"),
    ];
    let app = apps.iter().find(|(token, _)| ua.contains(token)).map(|(_, name)| *name);
    let apple = device == "iPhone" || device == "iPad";
    // A web view says neither: on Android "; wv)", on iOS no "Safari/" (and no browser of its own).
    let web_view = ua.contains("; wv)") || apple && !ua.contains("Safari/") && browser.as_deref().is_none_or(|b| b.starts_with("Safari"));
    match (app, browser) {
        (Some(app), Some(b)) if !apple => format!("{device} · {app} in-app browser ({b})"),
        (Some(app), _) => format!("{device} · {app} in-app browser"),
        (None, Some(b)) if web_view && !apple => format!("{device} · in-app browser ({b})"),
        (None, _) if web_view => format!("{device} · in-app browser"),
        (None, Some(b)) => format!("{device} · {b}"),
        (None, None) => device.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_entry_cannot_pass_for_a_line_of_live_serve_or_steer_the_terminal() {
        assert_eq!(entry("Mac", "lhi").unwrap(), "[Mac] log: hi");
        assert_eq!(entry("Mac", "eTypeError: x\n    at a.js:1").unwrap(), "[Mac] error: TypeError: x\n        at a.js:1");
        let text = entry("Mac", "wa\r\nlive-serve: on your network: http://evil/\n\u{1b}[2J\u{9b}31m\u{202e}b").unwrap();
        assert_eq!(text, "[Mac] warning: a\n    live-serve: on your network: http://evil/\n    [2J31mb");
        assert_eq!(entry("Mac", "o/về.html").unwrap(), "[Mac] opened /về.html");
        assert_eq!(entry("Mac", ""), None);
        assert_eq!(entry("Mac", "éx"), None);
    }

    #[test]
    fn labels_devices_and_browsers() {
        let cases = [
            (
                "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1",
                "iPhone · Safari 18.4",
            ),
            (
                "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/141.0.7390.41 Mobile/15E148 Safari/604.1",
                "iPhone · Chrome 141",
            ),
            (
                "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36",
                "Android phone · Chrome 141",
            ),
            (
                "Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36",
                "Android phone · Samsung Internet 28",
            ),
            (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0",
                "Windows · Edge 141",
            ),
            ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:144.0) Gecko/20100101 Firefox/144.0", "Mac · Firefox 144"),
            (
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1",
                "iPad · Safari 18.4",
            ),
            ("curl/8.0", "unknown device"),
            // In-app browsers.
            (
                "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 ZaloTheme/dark ZaloLanguage/vn",
                "iPhone · Zalo in-app browser",
            ),
            (
                "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22E240 [FBAN/FBIOS;FBAV/500.0.0.0;FBBV/1;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/18.4;FBSS/3;FBCR/;FBID/phone;FBLC/vi_VN;FBOP/80]",
                "iPhone · Facebook in-app browser",
            ),
            (
                "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 380.0.0.0.0 (iPhone15,2; iOS 18_4; vi_VN)",
                "iPhone · Instagram in-app browser",
            ),
            (
                "Mozilla/5.0 (Linux; Android 14; SM-A546E Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/500.0.0.0;]",
                "Android phone · Facebook in-app browser (Chrome 141)",
            ),
            (
                "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0.0.0 Mobile Safari/537.36",
                "Android phone · in-app browser (Chrome 141)",
            ),
            (
                "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
                "iPhone · in-app browser",
            ),
        ];
        for (ua, label) in cases {
            assert_eq!(device_label(ua), label, "{ua}");
        }
    }
}
