//! R2: a deliberately conservative one-line candidate. Context-sensitive
//! syntax falls back as a *whole* line. Do not publish intermediate records.
use super::{ascii, record, Fallible, Words};

fn interpolation(text: &[u16], mut at: usize) -> Fallible<usize> {
    at += 2;
    let mut quote = 0;
    while at + 1 < text.len() {
        let c = ascii(text, at);
        if quote != 0 {
            if c == b'\\' {
                at += 1;
            } else if c == quote {
                quote = 0;
            }
        } else if matches!(c, b'\'' | b'"') {
            quote = c;
        } else if c == b'}' && ascii(text, at + 1) == b'}' {
            return Ok(at + 2);
        }
        at += 1;
    }
    Err(-2)
}

pub(super) fn scan(text: &[u16], out: &mut Words) -> Fallible<()> {
    let c = |at| ascii(text, at);
    let mut i = 0;
    while i < text.len() {
        let start = i;
        match c(i) {
            b'{' if c(i + 1) == b'{' => {
                i = interpolation(text, i)?;
                if c(i) == b'~' {
                    return Err(-4);
                }
                record(out, 22, start, i, 2)?;
            }
            96 => {
                while c(i) == 96 {
                    i += 1;
                }
                let width = i - start;
                loop {
                    while i < text.len() && c(i) != 96 {
                        i += 1;
                    }
                    if i == text.len() {
                        return Err(-2);
                    }
                    let close = i;
                    while c(i) == 96 {
                        i += 1;
                    }
                    if i - close == width {
                        break;
                    }
                }
                record(out, 21, start, i, width)?;
            }
            b'$' => {
                i += 1;
                if !c(i).is_ascii_alphabetic() {
                    return Err(-4);
                }
                while i < text.len() && c(i) != b'$' {
                    if !c(i).is_ascii_alphanumeric() && !b"+-*/()=^_ ".contains(&c(i)) {
                        return Err(-4);
                    }
                    i += 1;
                }
                if i == text.len() {
                    return Err(-2);
                }
                if c(i - 1) == b' ' || c(i + 1).is_ascii_digit() || b"$_*~".contains(&c(i + 1)) {
                    return Err(-4);
                }
                i += 1;
                record(out, 23, start, i, 1)?;
            }
            b'\\' if c(i + 1) == b'(' => {
                i += 2;
                while i < text.len() && c(i) != b'\\' {
                    i += 1;
                }
                if c(i + 1) != b')' || b"*_~".contains(&c(i + 2)) {
                    return Err(-4);
                }
                i += 2;
                record(out, 23, start, i, 2)?;
            }
            b'\\' => {
                if !b"*_~(){}!+$%#".contains(&c(i + 1)) {
                    return Err(-4);
                }
                i += 2;
                record(out, 20, start, i, 0)?;
            }
            b'[' => {
                if i > 0 && c(i - 1) == b'!' {
                    return Err(-4);
                }
                i += 1;
                while c(i).is_ascii_alphanumeric() || b" .,-".contains(&c(i)) {
                    i += 1;
                }
                if i == start + 1 || c(i) != b']' || c(i + 1) != b'(' {
                    return Err(-4);
                }
                let label_end = i;
                i += 2;
                while c(i).is_ascii_alphanumeric() || b"./:?=#%-".contains(&c(i)) {
                    i += 1;
                }
                if c(i) != b')' {
                    return Err(-4);
                }
                i += 1;
                record(out, 24, start, i, label_end)?;
            }
            b'<' | b'&' | b']' | b'*' | b'_' | b'~' | b'\r' | b'\n' | b'@' | 0 => return Err(-4),
            b':' if c(i + 1) == b'/' && c(i + 2) == b'/' => return Err(-4),
            b'w' | b'W'
                if c(i + 1).eq_ignore_ascii_case(&b'w')
                    && c(i + 2).eq_ignore_ascii_case(&b'w')
                    && c(i + 3) == b'.' =>
            {
                return Err(-4)
            }
            _ => i += 1,
        }
    }
    Ok(())
}

fn name(text: &[u16], from: usize) -> Fallible<usize> {
    if !ascii(text, from).is_ascii_lowercase() {
        return Err(-5);
    }
    let mut i = from + 1;
    let valid = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    while valid(ascii(text, i)) || (ascii(text, i) == b'-' && valid(ascii(text, i + 1))) {
        i += 1;
        if i - from > 128 {
            return Err(-3);
        }
    }
    Ok(i)
}

fn spaces(text: &[u16], mut at: usize) -> usize {
    while matches!(ascii(text, at), b' ' | b'\t') {
        at += 1;
    }
    at
}

pub(super) fn tag(text: &[u16], out: &mut Words) -> Fallible<()> {
    if ascii(text, 0) != b'<' {
        return Err(-5);
    }
    let closing = ascii(text, 1) == b'/';
    let from = if closing { 2 } else { 1 };
    let end = name(text, from)?;
    let mut i = end;
    loop {
        let previous = i;
        i = spaces(text, i);
        let self_closing = ascii(text, i) == b'/' && ascii(text, i + 1) == b'>';
        if self_closing || ascii(text, i) == b'>' {
            if self_closing && closing {
                return Err(-5);
            }
            let kind = if closing {
                26
            } else if self_closing {
                27
            } else {
                25
            };
            return record(out, kind, from, end, i + if self_closing { 2 } else { 1 });
        }
        if closing || previous == i {
            return Err(-5);
        }
        let attr = i;
        i = name(text, attr)?;
        let eq = spaces(text, i);
        if ascii(text, eq) != b'=' {
            record(out, 28, attr, i, 0)?;
            continue;
        }
        let open = spaces(text, eq + 1);
        let quote = ascii(text, open);
        if !matches!(quote, b'"' | b'\'') {
            return Err(-5);
        }
        record(out, 28, attr, i, open + 1)?;
        i = open + 1;
        while i < text.len() && ascii(text, i) != quote {
            if ascii(text, i) == b'{' && ascii(text, i + 1) == b'{' {
                i = interpolation(text, i)?;
            } else if ascii(text, i) == b'&' {
                return Err(-5);
            } else {
                i += 1;
            }
        }
        if i == text.len() {
            return Err(-2);
        }
        record(out, 29, open + 1, i, 0)?;
        i += 1;
    }
}

// The host knows whether a manifest is a leaf or a container. It sends the
// original names for container openings/closings only; never guess a plugin's
// shape in Rust. Pair indices point into the host's array of UTF-16 spans.
pub(super) fn pairs(text: &[u16], out: &mut Words) -> Fallible<()> {
    let mut stack = Vec::new();
    let mut i = 0;
    let mut ordinal = 0;
    while i < text.len() {
        let kind = ascii(text, i);
        let from = i + 1;
        i = name(text, from)?;
        if ascii(text, i) != b'\n' {
            return Err(-5);
        }
        match kind {
            b'+' => {
                if stack.len() >= 256 {
                    return Err(-3);
                }
                stack.push((ordinal, from, i));
            }
            b'-' => {
                let (open, start, end) = stack.pop().ok_or(-6)?;
                if text[start..end] != text[from..i] {
                    return Err(-6);
                }
                record(out, 30, open, ordinal, stack.len())?;
            }
            _ => return Err(-5),
        }
        i += 1;
        ordinal += 1;
    }
    if stack.is_empty() {
        Ok(())
    } else {
        Err(-6)
    }
}
