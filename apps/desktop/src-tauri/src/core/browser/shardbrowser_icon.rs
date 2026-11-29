use flate2::Compression;
use flate2::write::ZlibEncoder;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

const SIZE: u32 = 512;
const STYLE: &str = "raccoon-profile-icon-v1";

#[derive(Clone, Copy)]
struct Rgba([u8; 4]);

struct Canvas {
    pixels: Vec<u8>,
}

impl Canvas {
    fn new() -> Self {
        Self {
            pixels: vec![0; (SIZE * SIZE * 4) as usize],
        }
    }

    fn blend(&mut self, x: i32, y: i32, color: Rgba, coverage: f32) {
        if x < 0 || y < 0 || x >= SIZE as i32 || y >= SIZE as i32 || coverage <= 0.0 {
            return;
        }
        let index = ((y as u32 * SIZE + x as u32) * 4) as usize;
        let src_a = color.0[3] as f32 / 255.0 * coverage.min(1.0);
        let dst_a = self.pixels[index + 3] as f32 / 255.0;
        let out_a = src_a + dst_a * (1.0 - src_a);
        if out_a <= f32::EPSILON {
            return;
        }
        for channel in 0..3 {
            let src = color.0[channel] as f32 / 255.0;
            let dst = self.pixels[index + channel] as f32 / 255.0;
            let value = (src * src_a + dst * dst_a * (1.0 - src_a)) / out_a;
            self.pixels[index + channel] = (value * 255.0).round().clamp(0.0, 255.0) as u8;
        }
        self.pixels[index + 3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
    }

    fn fill_rounded_rect(
        &mut self,
        left: f32,
        top: f32,
        right: f32,
        bottom: f32,
        radius: f32,
        color: Rgba,
    ) {
        let offsets = [0.25_f32, 0.75];
        for y in top.floor() as i32..bottom.ceil() as i32 {
            for x in left.floor() as i32..right.ceil() as i32 {
                let mut hits = 0;
                for oy in offsets {
                    for ox in offsets {
                        if inside_rounded(
                            x as f32 + ox,
                            y as f32 + oy,
                            left,
                            top,
                            right,
                            bottom,
                            radius,
                        ) {
                            hits += 1;
                        }
                    }
                }
                self.blend(x, y, color, hits as f32 / 4.0);
            }
        }
    }

    fn fill_rect(&mut self, x: i32, y: i32, width: i32, height: i32, color: Rgba) {
        for py in y..y + height {
            for px in x..x + width {
                self.blend(px, py, color, 1.0);
            }
        }
    }
}

fn inside_rounded(
    x: f32,
    y: f32,
    left: f32,
    top: f32,
    right: f32,
    bottom: f32,
    radius: f32,
) -> bool {
    if x < left || x > right || y < top || y > bottom {
        return false;
    }
    let center_x = if x < left + radius {
        left + radius
    } else if x > right - radius {
        right - radius
    } else {
        return true;
    };
    let center_y = if y < top + radius {
        top + radius
    } else if y > bottom - radius {
        bottom - radius
    } else {
        return true;
    };
    let dx = x - center_x;
    let dy = y - center_y;
    dx * dx + dy * dy <= radius * radius
}

pub fn ensure_profile_icon(root: &Path, config: &Value) -> Result<PathBuf, String> {
    let name = config
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or("Profile");
    let color = config
        .pointer("/_meta/color")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|color| !color.is_empty());
    let key = format!("{name}\u{1}{}\u{1}{STYLE}", color.unwrap_or(""));
    let hash = format!("{:x}", Sha256::digest(key.as_bytes()));
    let directory = root.join("profile-icons");
    fs::create_dir_all(&directory)
        .map_err(|error| format!("create profile icon directory: {error}"))?;
    let path = directory.join(format!("{hash}.png"));
    if path
        .metadata()
        .is_ok_and(|metadata| metadata.is_file() && metadata.len() > 8)
    {
        return std::path::absolute(&path)
            .map_err(|error| format!("resolve profile icon: {error}"));
    }

    let pixels = render(name, color);
    let temporary = directory.join(format!(".{hash}.{}.tmp", uuid::Uuid::new_v4().simple()));
    write_png(&temporary, &pixels)?;
    if let Err(error) = fs::rename(&temporary, &path) {
        let _ = fs::remove_file(&temporary);
        if !path.is_file() {
            return Err(format!("store profile icon: {error}"));
        }
    }
    std::path::absolute(&path).map_err(|error| format!("resolve profile icon: {error}"))
}

fn render(name: &str, raw_color: Option<&str>) -> Vec<u8> {
    let background = raw_color
        .and_then(parse_hex)
        .unwrap_or_else(|| accent_color(name));
    let foreground = text_color(background);
    let lines = display_lines(name);
    let scale = fit_scale(&lines);
    let line_height = 7 * scale;
    let gap = 2 * scale;
    let total_height =
        lines.len() as u32 * line_height + lines.len().saturating_sub(1) as u32 * gap;
    let mut top = (SIZE - total_height) as f32 / 2.0;
    let mut canvas = Canvas::new();
    canvas.fill_rounded_rect(28.0, 28.0, 484.0, 484.0, 108.0, background);

    for line in lines {
        let width = text_width(&line, scale);
        let left = (SIZE as f32 - width) / 2.0;
        draw_text(
            &mut canvas,
            &line,
            left,
            top + 3.0,
            scale,
            Rgba([0, 0, 0, 96]),
        );
        draw_text(&mut canvas, &line, left, top, scale, foreground);
        top += (line_height + gap) as f32;
    }
    canvas.pixels
}

fn display_lines(name: &str) -> Vec<String> {
    let normalized = normalize_name(name);
    if normalized.len() <= 8 {
        return vec![normalized];
    }
    let words = normalized.split(' ').collect::<Vec<_>>();
    if words.len() == 1 {
        if normalized.len() <= 12 {
            return vec![normalized];
        }
        let middle = normalized.len() / 2;
        return vec![
            normalized[..middle].to_string(),
            normalized[middle..].to_string(),
        ];
    }
    let mut best = (usize::MAX, 1);
    for split in 1..words.len() {
        let left = words[..split].join(" ").len();
        let right = words[split..].join(" ").len();
        let score = left.max(right);
        if score < best.0 {
            best = (score, split);
        }
    }
    vec![
        words[..best.1].join(" ").chars().take(14).collect(),
        words[best.1..].join(" ").chars().take(14).collect(),
    ]
}

fn normalize_name(name: &str) -> String {
    let value = name
        .chars()
        .map(|character| match character {
            'a'..='z' => character.to_ascii_uppercase(),
            'A'..='Z' | '0'..='9' | ' ' | '-' | '_' | '.' => character,
            _ => ' ',
        })
        .collect::<String>();
    let value = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if value.is_empty() {
        "PROFILE".into()
    } else {
        value
    }
}

fn fit_scale(lines: &[String]) -> u32 {
    for scale in (4..=30).rev() {
        let width = lines
            .iter()
            .map(|line| text_width(line, scale))
            .fold(0.0_f32, f32::max);
        let height =
            lines.len() as u32 * 7 * scale + lines.len().saturating_sub(1) as u32 * 2 * scale;
        if width <= 380.0 && height <= 230 {
            return scale;
        }
    }
    4
}

fn text_width(text: &str, scale: u32) -> f32 {
    let count = text.chars().count() as u32;
    if count == 0 {
        0.0
    } else {
        (count * 6 - 1) as f32 * scale as f32
    }
}

fn draw_text(canvas: &mut Canvas, text: &str, left: f32, top: f32, scale: u32, color: Rgba) {
    let mut cursor = left;
    for character in text.chars() {
        let glyph = glyph(character).or_else(|| glyph('?')).unwrap_or([0; 7]);
        for (row, bits) in glyph.iter().enumerate() {
            for column in 0..5 {
                if *bits & (1_u8 << (4 - column)) != 0 {
                    canvas.fill_rect(
                        cursor.round() as i32 + column as i32 * scale as i32,
                        top.round() as i32 + row as i32 * scale as i32,
                        scale as i32,
                        scale as i32,
                        color,
                    );
                }
            }
        }
        cursor += (6 * scale) as f32;
    }
}

fn parse_hex(raw: &str) -> Option<Rgba> {
    let value = raw.trim().trim_start_matches('#');
    if !value.is_ascii() {
        return None;
    }
    let component = |index: usize| u8::from_str_radix(&value[index..index + 2], 16).ok();
    match value.len() {
        3 => {
            let expand =
                |index: usize| u8::from_str_radix(&value[index..index + 1].repeat(2), 16).ok();
            Some(Rgba([expand(0)?, expand(1)?, expand(2)?, 255]))
        }
        6 => Some(Rgba([component(0)?, component(2)?, component(4)?, 255])),
        _ => None,
    }
}

fn accent_color(name: &str) -> Rgba {
    let mut hash = 1469598103934665603_u64;
    for byte in name.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(1099511628211);
    }
    hsv((hash % 360) as f32, 0.68, 0.82)
}

fn text_color(background: Rgba) -> Rgba {
    let luminance = 0.299 * background.0[0] as f32
        + 0.587 * background.0[1] as f32
        + 0.114 * background.0[2] as f32;
    if luminance > 156.0 {
        Rgba([20, 22, 28, 255])
    } else {
        Rgba([255, 255, 255, 255])
    }
}

fn hsv(hue: f32, saturation: f32, value: f32) -> Rgba {
    let chroma = value * saturation;
    let section = (hue / 60.0) % 6.0;
    let x = chroma * (1.0 - (section % 2.0 - 1.0).abs());
    let (red, green, blue) = match section as u32 {
        0 => (chroma, x, 0.0),
        1 => (x, chroma, 0.0),
        2 => (0.0, chroma, x),
        3 => (0.0, x, chroma),
        4 => (x, 0.0, chroma),
        _ => (chroma, 0.0, x),
    };
    let offset = value - chroma;
    Rgba([
        ((red + offset) * 255.0).round() as u8,
        ((green + offset) * 255.0).round() as u8,
        ((blue + offset) * 255.0).round() as u8,
        255,
    ])
}

fn write_png(path: &Path, pixels: &[u8]) -> Result<(), String> {
    let stride = (SIZE * 4) as usize;
    let mut raw = Vec::with_capacity((stride + 1) * SIZE as usize);
    for row in pixels.chunks_exact(stride) {
        raw.push(0);
        raw.extend_from_slice(row);
    }
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(&raw)
        .map_err(|error| format!("compress profile icon: {error}"))?;
    let compressed = encoder
        .finish()
        .map_err(|error| format!("compress profile icon: {error}"))?;

    let mut png = Vec::new();
    png.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    let mut header = Vec::with_capacity(13);
    header.extend_from_slice(&SIZE.to_be_bytes());
    header.extend_from_slice(&SIZE.to_be_bytes());
    header.extend_from_slice(&[8, 6, 0, 0, 0]);
    write_chunk(&mut png, b"IHDR", &header);
    write_chunk(&mut png, b"IDAT", &compressed);
    write_chunk(&mut png, b"IEND", &[]);
    fs::write(path, png).map_err(|error| format!("write profile icon: {error}"))
}

fn write_chunk(output: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    output.extend_from_slice(&(data.len() as u32).to_be_bytes());
    output.extend_from_slice(kind);
    output.extend_from_slice(data);
    let mut checked = Vec::with_capacity(4 + data.len());
    checked.extend_from_slice(kind);
    checked.extend_from_slice(data);
    output.extend_from_slice(&crc32(&checked).to_be_bytes());
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = u32::MAX;
    for byte in data {
        crc ^= *byte as u32;
        for _ in 0..8 {
            crc = if crc & 1 == 0 {
                crc >> 1
            } else {
                (crc >> 1) ^ 0xedb8_8320
            };
        }
    }
    !crc
}

fn glyph(character: char) -> Option<[u8; 7]> {
    Some(match character {
        'A' => [
            0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001,
        ],
        'B' => [
            0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110,
        ],
        'C' => [
            0b01111, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b01111,
        ],
        'D' => [
            0b11110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b11110,
        ],
        'E' => [
            0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111,
        ],
        'F' => [
            0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000,
        ],
        'G' => [
            0b01111, 0b10000, 0b10000, 0b10111, 0b10001, 0b10001, 0b01111,
        ],
        'H' => [
            0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001,
        ],
        'I' => [
            0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b11111,
        ],
        'J' => [
            0b00111, 0b00010, 0b00010, 0b00010, 0b10010, 0b10010, 0b01100,
        ],
        'K' => [
            0b10001, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010, 0b10001,
        ],
        'L' => [
            0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111,
        ],
        'M' => [
            0b10001, 0b11011, 0b10101, 0b10101, 0b10001, 0b10001, 0b10001,
        ],
        'N' => [
            0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001,
        ],
        'O' => [
            0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110,
        ],
        'P' => [
            0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000,
        ],
        'Q' => [
            0b01110, 0b10001, 0b10001, 0b10001, 0b10101, 0b10010, 0b01101,
        ],
        'R' => [
            0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001,
        ],
        'S' => [
            0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110,
        ],
        'T' => [
            0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100,
        ],
        'U' => [
            0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110,
        ],
        'V' => [
            0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01010, 0b00100,
        ],
        'W' => [
            0b10001, 0b10001, 0b10001, 0b10101, 0b10101, 0b10101, 0b01010,
        ],
        'X' => [
            0b10001, 0b10001, 0b01010, 0b00100, 0b01010, 0b10001, 0b10001,
        ],
        'Y' => [
            0b10001, 0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100,
        ],
        'Z' => [
            0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b11111,
        ],
        '0' => [
            0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110,
        ],
        '1' => [
            0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110,
        ],
        '2' => [
            0b01110, 0b10001, 0b00001, 0b00010, 0b00100, 0b01000, 0b11111,
        ],
        '3' => [
            0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110,
        ],
        '4' => [
            0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010,
        ],
        '5' => [
            0b11111, 0b10000, 0b10000, 0b11110, 0b00001, 0b00001, 0b11110,
        ],
        '6' => [
            0b01110, 0b10000, 0b10000, 0b11110, 0b10001, 0b10001, 0b01110,
        ],
        '7' => [
            0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000,
        ],
        '8' => [
            0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110,
        ],
        '9' => [
            0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00001, 0b01110,
        ],
        '-' => [
            0b00000, 0b00000, 0b00000, 0b11111, 0b00000, 0b00000, 0b00000,
        ],
        '_' => [
            0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b11111,
        ],
        '.' => [
            0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b00110, 0b00110,
        ],
        '?' => [
            0b01110, 0b10001, 0b00001, 0b00010, 0b00100, 0b00000, 0b00100,
        ],
        ' ' => [0; 7],
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_ascii_uppercase_and_split_at_word_boundaries() {
        assert_eq!(normalize_name("Dawn Badger"), "DAWN BADGER");
        assert_eq!(display_lines("Dawn Badger"), vec!["DAWN", "BADGER"]);
        assert_eq!(display_lines("Li Wei"), vec!["LI WEI"]);
        assert_eq!(
            display_lines("Alexandria Winterbourne"),
            vec!["ALEXANDRIA", "WINTERBOURNE"]
        );
        assert_eq!(normalize_name("狐獴"), "PROFILE");
    }

    #[test]
    fn colors_accept_short_and_long_hex() {
        assert_eq!(parse_hex("#0af").unwrap().0, [0, 170, 255, 255]);
        assert_eq!(parse_hex("336699").unwrap().0, [51, 102, 153, 255]);
        assert!(parse_hex("nope").is_none());
        assert!(parse_hex("色色").is_none());
    }

    #[test]
    fn every_supported_character_has_a_glyph() {
        for character in "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.".chars() {
            assert!(glyph(character).is_some(), "{character}");
        }
    }

    #[test]
    fn icons_are_absolute_cached_pngs_keyed_by_name_and_colour() {
        let root = std::env::temp_dir().join(format!(
            "raccoon-profile-icon-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let config = serde_json::json!({
            "name": "Dawn Badger",
            "_meta": { "color": "#336699" }
        });
        let first = ensure_profile_icon(&root, &config).unwrap();
        assert!(first.is_absolute() && first.is_file());
        assert!(
            std::fs::read(&first)
                .unwrap()
                .starts_with(b"\x89PNG\r\n\x1a\n")
        );
        assert_eq!(ensure_profile_icon(&root, &config).unwrap(), first);

        let other = serde_json::json!({
            "name": "Dawn Badger",
            "_meta": { "color": "#993366" }
        });
        assert_ne!(ensure_profile_icon(&root, &other).unwrap(), first);
        let _ = std::fs::remove_dir_all(root);
    }
}
