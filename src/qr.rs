//! A QR code of the network address, so a phone opens the page by pointing its camera at the screen
//! instead of typing `http://192.168.1.20:5500/`: drawn in the terminal with block characters, or as an
//! SVG image for editors.

use qrcodegen::{QrCode, QrCodeEcc};

/// Modules of light margin around the code. The spec asks for 4; 2 scan fine on a screen and keep the
/// code small, and the terminal's own background adds to it.
const BORDER: i32 = 2;

/// `text` as a QR code, one string per line, two rows of modules per line (the upper and lower half
/// of a character cell). Light modules are drawn and dark ones left blank: on the usual dark terminal
/// that shows dark on light, as cameras expect. None if `text` is too long for a QR code.
pub fn lines(text: &str) -> Option<Vec<String>> {
    let qr = QrCode::encode_text(text, QrCodeEcc::Low).ok()?;
    let end = qr.size() + BORDER;
    // Outside the code, get_module is false (light): the margin comes for free.
    let light = |x: i32, y: i32| y < end && !qr.get_module(x, y);
    let lines = (-BORDER..end)
        .step_by(2)
        .map(|y| {
            (-BORDER..end)
                .map(|x| match (light(x, y), light(x, y + 1)) {
                    (true, true) => '█',
                    (true, false) => '▀',
                    (false, true) => '▄',
                    (false, false) => ' ',
                })
                .collect()
        })
        .collect();
    Some(lines)
}

/// `text` as a QR code in an SVG image, dark on white, one unit a module, with the margin of 4 modules
/// the spec asks for. None if `text` is too long for a QR code.
pub fn svg(text: &str) -> Option<String> {
    let qr = QrCode::encode_text(text, QrCodeEcc::Medium).ok()?;
    let mut dark = String::new();
    for y in 0..qr.size() {
        for x in (0..qr.size()).filter(|&x| qr.get_module(x, y)) {
            dark.push_str(&format!("M{} {}h1v1h-1z", x + 4, y + 4));
        }
    }
    let size = qr.size() + 8;
    Some(format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {size} {size}\" shape-rendering=\"crispEdges\">\
         <path fill=\"#fff\" d=\"M0 0h{size}v{size}H0z\"/><path fill=\"#000\" d=\"{dark}\"/></svg>"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn draws_a_square_code_with_a_light_margin() {
        let url = "http://192.168.1.20:5500/";
        let lines = lines(url).unwrap();
        let size = QrCode::encode_text(url, QrCodeEcc::Low).unwrap().size();
        let width = (size + 2 * BORDER) as usize;
        assert!(lines.iter().all(|l| l.chars().count() == width), "every line as wide as the code");
        assert_eq!(lines.len(), width.div_ceil(2), "two rows a line");
        assert!(lines[0].chars().all(|c| c == '█'), "the top margin is light: {}", lines[0]);
        // So are the sides; codes have an odd size, so the last line draws only its upper half.
        let (last, rest) = lines.split_last().unwrap();
        assert!(rest.iter().all(|l| l.starts_with("██") && l.ends_with("██")), "the sides are light");
        assert!(last.chars().all(|c| c == '▀'), "the bottom margin: {last}");
        // A finder pattern's dark outline, right after the left margin, on the first line of the code.
        assert!(lines[1].chars().nth(2) == Some('▄') || lines[1].chars().nth(2) == Some(' '), "{}", lines[1]);
        assert_eq!(super::lines(url), Some(lines), "the same every time");
    }

    #[test]
    fn draws_every_dark_module_in_the_svg() {
        let url = "http://192.168.1.20:5500/a%20b.html?x=1&y=2";
        let qr = QrCode::encode_text(url, QrCodeEcc::Medium).unwrap();
        let dark = (0..qr.size()).flat_map(|y| (0..qr.size()).map(move |x| (x, y))).filter(|&(x, y)| qr.get_module(x, y));
        let svg = svg(url).unwrap();
        assert_eq!(svg.matches("h1v1h-1z").count(), dark.count());
        assert!(svg.contains("M4 4h1v1h-1z"), "the first finder pattern starts after the margin");
        assert!(!svg.contains("a%20b"), "the text itself is not in the markup");
    }

    #[test]
    fn a_text_too_long_has_no_code() {
        assert!(lines(&"x".repeat(5000)).is_none());
        assert!(svg(&"x".repeat(5000)).is_none());
    }
}
