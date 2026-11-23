//! Strict decoding and conservative structural checks; these cannot certify audio accuracy.
use crate::transcript::Segment;
use serde_json::Value;
use std::collections::HashMap;

pub(super) const MAX_TEXT: usize = 2 * 1024 * 1024;
const MAX_CUES: usize = 30_000;

type Parsed<T> = Result<T, &'static str>;
const INVALID: &str = "字幕格式或时间轴异常，已改用语音识别。";

fn cue(start: f64, stop: f64, text: &str) -> Parsed<Segment> {
    if !start.is_finite() || !stop.is_finite() || start < 0.0 || stop <= start || stop > 14_402.0 {
        return Err(INVALID);
    }
    let text = clean_text(text)?;
    if text.is_empty() {
        return Err(INVALID);
    }
    Ok(Segment {
        start: (start * 100.0).round() as i64,
        stop: (stop * 100.0).round() as i64,
        text,
        speaker: None,
    })
}

// Remove only timed-caption presentation markup; never rewrite or complete the words.
fn clean_text(text: &str) -> Parsed<String> {
    if text.len() > 16_384
        || text
            .chars()
            .any(|c| c == '\u{fffd}' || (c.is_control() && !matches!(c, '\n' | '\r' | '\t')))
    {
        return Err(INVALID);
    }
    let mut output = String::new();
    let mut remaining = text;
    while let Some(start) = remaining.find('<') {
        output.push_str(&remaining[..start]);
        let tail = &remaining[start..];
        let Some(end) = tail.find('>') else {
            output.push_str(tail);
            remaining = "";
            break;
        };
        let tag = &tail[1..end];
        let name = tag.strip_prefix('/').unwrap_or(tag);
        let presentation = ["b", "i", "u", "ruby", "rt", "c", "v", "lang"].contains(&name)
            || name.strip_prefix("c.").is_some_and(|classes| {
                !classes.is_empty()
                    && classes
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_'))
            })
            || name
                .strip_prefix("v ")
                .is_some_and(|voice| !voice.is_empty() && !voice.contains('<'))
            || name
                .strip_prefix("lang ")
                .is_some_and(|language| !language.is_empty() && language.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-'))
            || tag.contains('.') && tag.bytes().all(|c| c.is_ascii_digit() || matches!(c, b':' | b'.')) && timestamp(tag).is_ok();
        if matches!(name, "br" | "br/") {
            output.push(' ');
        } else if !presentation {
            // Mathematical comparisons and unknown markup can be transcript words.
            output.push_str(&tail[..=end]);
        }
        remaining = &tail[end + 1..];
    }
    output.push_str(remaining);
    for (entity, decoded) in [
        ("&lt;", "<"),
        ("&gt;", ">"),
        ("&quot;", "\""),
        ("&#39;", "'"),
        ("&nbsp;", " "),
        ("&amp;", "&"),
    ] {
        output = output.replace(entity, decoded);
    }
    // Unsupported escapes may otherwise be silently shown as real transcript words.
    if output.contains("&#") {
        return Err(INVALID);
    }
    Ok(output.split_whitespace().collect::<Vec<_>>().join(" "))
}

fn timestamp(raw: &str) -> Parsed<f64> {
    let normalized = raw.replace(',', ".");
    let parts: Vec<_> = normalized.split(':').collect();
    let (hours, minutes, seconds) = match parts.as_slice() {
        [minutes, seconds] => (0.0, minutes.parse::<f64>().map_err(|_| INVALID)?, *seconds),
        [hours, minutes, seconds] => (
            hours.parse::<f64>().map_err(|_| INVALID)?,
            minutes.parse::<f64>().map_err(|_| INVALID)?,
            *seconds,
        ),
        _ => return Err(INVALID),
    };
    let seconds = seconds.parse::<f64>().map_err(|_| INVALID)?;
    if !hours.is_finite()
        || !minutes.is_finite()
        || !seconds.is_finite()
        || hours < 0.0
        || minutes < 0.0
        || minutes >= 60.0
        || !(0.0..60.0).contains(&seconds)
    {
        return Err(INVALID);
    }
    Ok(hours * 3600.0 + minutes * 60.0 + seconds)
}

fn timed_text(text: &str) -> Parsed<Vec<Segment>> {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut segments = Vec::new();
    for block in normalized.split("\n\n") {
        let lines: Vec<_> = block.lines().map(str::trim).collect();
        if lines.is_empty() || lines.iter().all(|line| line.is_empty()) {
            continue;
        }
        if lines[0].starts_with("WEBVTT") || lines[0].starts_with("NOTE") || matches!(lines[0], "STYLE" | "REGION") {
            continue;
        }
        let Some(index) = lines.iter().position(|line| line.contains(" --> ")) else {
            return Err(INVALID);
        };
        let (start, stop) = lines[index].split_once(" --> ").ok_or(INVALID)?;
        let stop = stop.split_whitespace().next().ok_or(INVALID)?;
        let content = lines[index + 1..].join("\n");
        segments.push(cue(timestamp(start)?, timestamp(stop)?, &content)?);
        if segments.len() > MAX_CUES {
            return Err(INVALID);
        }
    }
    Ok(segments)
}

pub(super) fn parse(bytes: &[u8], format: &str) -> Parsed<Vec<Segment>> {
    if bytes.len() > MAX_TEXT {
        return Err(INVALID);
    }
    let text = std::str::from_utf8(bytes)
        .map_err(|_| INVALID)?
        .trim_start_matches('\u{feff}');
    match format {
        "srt" | "vtt" => timed_text(text),
        "bcc" => {
            let value: Value = serde_json::from_str(text).map_err(|_| INVALID)?;
            let rows = value["body"].as_array().ok_or(INVALID)?;
            if rows.len() > MAX_CUES {
                return Err(INVALID);
            }
            rows.iter()
                .map(|row| {
                    cue(
                        row["from"].as_f64().ok_or(INVALID)?,
                        row["to"].as_f64().ok_or(INVALID)?,
                        row["content"].as_str().ok_or(INVALID)?,
                    )
                })
                .collect()
        }
        "json3" => {
            let value: Value = serde_json::from_str(text).map_err(|_| INVALID)?;
            let rows = value["events"].as_array().ok_or(INVALID)?;
            if rows.len() > MAX_CUES {
                return Err(INVALID);
            }
            let mut segments = Vec::new();
            for row in rows {
                let Some(parts) = row["segs"].as_array() else { continue };
                let content = parts
                    .iter()
                    .map(|part| part["utf8"].as_str().ok_or(INVALID))
                    .collect::<Parsed<Vec<_>>>()?
                    .join("");
                if content.trim().is_empty() {
                    continue;
                }
                let start = row["tStartMs"].as_f64().ok_or(INVALID)? / 1000.0;
                let duration = row["dDurationMs"].as_f64().ok_or(INVALID)? / 1000.0;
                segments.push(cue(start, start + duration, &content)?);
            }
            Ok(segments)
        }
        _ => Err("字幕格式暂不支持，已改用语音识别。"),
    }
}

pub(super) fn validate(segments: &[Segment], duration: f64) -> Parsed<()> {
    if !duration.is_finite() || !(1.0..=14_400.0).contains(&duration) {
        return Err("无法确认视频时长与字幕完整性，已改用语音识别。");
    }
    if segments.is_empty() || (duration >= 15.0 && segments.len() < 3) {
        return Err("字幕正文过少，已改用语音识别。");
    }
    let duration = duration * 100.0;
    let mut previous_start = -1;
    let mut previous_stop = 0;
    let mut covered = 0;
    let mut longest_gap = 0;
    let mut characters = 0;
    let mut repeated: HashMap<&str, usize> = HashMap::new();
    for segment in segments {
        if segment.start < 0
            || segment.stop <= segment.start
            || segment.stop as f64 > duration + 200.0
            || segment.start < previous_start
            || segment.start + 20 < previous_stop
        {
            return Err(INVALID);
        }
        let count = segment.text.chars().filter(|c| !c.is_whitespace()).count();
        if count == 0 || count as f64 / ((segment.stop - segment.start) as f64 / 100.0) > 60.0 {
            return Err(INVALID);
        }
        characters += count;
        longest_gap = longest_gap.max(segment.start - previous_stop);
        covered += segment.stop - segment.start.max(previous_stop);
        previous_start = segment.start;
        previous_stop = segment.stop;
        *repeated.entry(&segment.text).or_default() += 1;
    }
    let first = segments[0].start as f64;
    let last = previous_stop as f64;
    let edge = 3000.0_f64.min(duration * 0.1).max(200.0);
    if first > edge
        || duration - last > edge
        || covered as f64 / duration < 0.65
        || longest_gap as f64 > (duration * 0.05).max(3000.0)
    {
        return Err("字幕存在明显缺段或覆盖不足，已改用语音识别。");
    }
    if characters < 12 || characters as f64 / (duration / 100.0) < 0.3 {
        return Err("字幕正文过少，已改用语音识别。");
    }
    if segments.len() >= 10 && repeated.values().copied().max().unwrap_or_default() * 3 > segments.len() {
        return Err("字幕存在大量重复内容，已改用语音识别。");
    }
    Ok(())
}
