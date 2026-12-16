// Every top-level record spans [start, next). Its node excludes the final
// line ending. Interpolation records immediately follow their owning block.
#[repr(C)]
pub struct Record {
    kind: Kind,
    start: u32,
    end: u32,
    next: u32,
    body_start: u32,
    body_end: u32,
    argument: u32,
}

#[repr(u32)]
enum Kind {
    Blank = 0,
    TextBlock = 1,
    InlineBlock = 2,
    Code = 3,
    Tag = 4,
    Rule = 5,
    Interpolation = 6,
    List = 7,
    Quote = 8,
    Item = 9,
    Table = 10,
    Cell = 11,
    Math = 12,
    Definition = 13,
    IndentedCode = 14,
    Attribute = 15,
    Region = 16,
}

pub enum Fallback {
    Context = 1,
    Fence = 2,
    Capacity = 3,
}

type Result<T> = std::result::Result<T, Fallback>;

// At most one blank run between consecutive blocks. Keep speculative
// allocation bounded even for an input made entirely of tiny delimiters.
const MAX_RECORDS: usize = 20_001;

fn push(records: &mut Vec<Record>, record: Record) -> Result<()> {
    if records.len() == MAX_RECORDS {
        return Err(Fallback::Capacity);
    }
    records.push(record);
    Ok(())
}

fn ascii(unit: u16) -> u8 {
    u8::try_from(unit).unwrap_or(0xff)
}

fn space(unit: u16) -> bool {
    matches!(ascii(unit), b' ' | b'\t')
}

fn trim_end(source: &[u16], start: usize, mut end: usize) -> usize {
    while end > start && space(source[end - 1]) {
        end -= 1;
    }
    end
}

#[derive(Clone, Copy)]
struct Line {
    start: usize,
    end: usize,
    next: usize,
}

impl Line {
    fn read(source: &[u16], start: usize) -> Self {
        let mut end = start;
        while end < source.len() && !matches!(source[end], 10 | 13) {
            end += 1;
        }
        let next = match source.get(end) {
            Some(13) if source.get(end + 1) == Some(&10) => end + 2,
            Some(_) => end + 1,
            None => end,
        };
        Self { start, end, next }
    }

    fn record(self, kind: Kind) -> Record {
        Record {
            kind,
            start: self.start as u32,
            end: self.end as u32,
            next: self.next as u32,
            body_start: self.start as u32,
            body_end: self.end as u32,
            argument: 0,
        }
    }
}

fn run(text: &[u16], marker: u16) -> usize {
    text.iter().take_while(|&&c| c == marker).count()
}

fn fence(source: &[u16], open: Line, width: usize) -> Result<Record> {
    let marker = source[open.start];
    let info = &source[open.start + width..open.end];
    // The shared block grammar's fence regexp ends before JS line separators.
    if info.iter().any(|&unit| matches!(unit, 0x2028 | 0x2029))
        || (marker == 96 && info.contains(&marker))
        || info.iter().any(|&c| matches!(ascii(c), b'&' | b'\\'))
    {
        return Err(Fallback::Fence);
    }
    let mut offset = open.next;
    let mut body_end = offset;
    while offset < source.len() {
        let line = Line::read(source, offset);
        let text = &source[offset..line.end];
        let indent = run(text, 32);
        if indent <= 3 {
            let count = run(&text[indent..], marker);
            if count >= width && text[indent + count..].iter().copied().all(space) {
                let mut code = line.record(Kind::Code);
                code.start = open.start as u32;
                code.body_start = open.next as u32;
                code.body_end = body_end as u32;
                code.argument = (open.start + width) as u32;
                return Ok(code);
            }
        }
        body_end = line.end;
        offset = line.next;
    }
    Err(Fallback::Fence)
}

fn interpolation_end(source: &[u16], mut at: usize, end: usize) -> Option<usize> {
    let mut quote = None;
    while at + 1 < end {
        let ch = ascii(source[at]);
        if let Some(delimiter) = quote {
            if ch == b'\\' {
                at += 1;
            } else if ch == delimiter {
                quote = None;
            }
        } else if matches!(ch, b'\'' | b'"') {
            quote = Some(ch);
        } else if ch == b'}' && source[at + 1] == 125 {
            return Some(at + 2);
        }
        at += 1;
    }
    None
}

fn possible_url(text: &[u16]) -> bool {
    match ascii(text[0]) {
        b':' => text.starts_with(&[58, 47, 47]),
        b'w' | b'W' => text.get(3) == Some(&46)
            && text[1..3].iter().all(|&c| ascii(c).eq_ignore_ascii_case(&b'w')),
        _ => false,
    }
}

fn text_block(
    source: &[u16],
    records: &mut Vec<Record>,
    line: Line,
    start: usize,
    end: usize,
    depth: usize,
) -> Result<()> {
    let owner = records.len();
    let mut block = line.record(Kind::TextBlock);
    block.body_start = start as u32;
    block.body_end = end as u32;
    block.argument = depth as u32;
    push(records, block)?;
    let mut at = start;
    while at < end {
        let ch = ascii(source[at]);
        if ch == b'{' && at + 1 < end && source[at + 1] == 123 {
            let stop = interpolation_end(source, at + 2, end).ok_or(Fallback::Context)?;
            let token = Line {
                start: at,
                end: stop,
                next: stop,
            };
            push(records, token.record(Kind::Interpolation))?;
            at = stop;
            continue;
        }
        if possible_url(&source[at..end])
            || matches!(
                ch,
                0 | b'*'
                    | b'_'
                    | b'~'
                    | 96
                    | b'$'
                    | b'\\'
                    | b'['
                    | b']'
                    | b'<'
                    | b'&'
                    | b'@'
                    | b'\r'
                    | b'\n'
            )
        {
            // A delimiter may bind across an interpolation. Delegate the
            // entire inline range, including any tokens already scanned.
            records.truncate(owner + 1);
            records[owner].kind = Kind::InlineBlock;
            break;
        }
        at += 1;
    }
    Ok(())
}

fn heading(text: &[u16]) -> usize {
    let depth = run(text, 35);
    if (1..=6).contains(&depth) && (depth == text.len() || space(text[depth])) {
        depth
    } else {
        0
    }
}

fn rule(text: &[u16]) -> bool {
    let marker = text[0];
    if !matches!(ascii(marker), b'*' | b'-' | b'_') {
        return false;
    }
    let mut markers = 0;
    for &unit in text {
        if unit == marker {
            markers += 1;
        } else if !space(unit) {
            return false;
        }
    }
    markers >= 3
}

fn item_marker(text: &[u16]) -> Option<(usize, u16)> {
    let digits = text
        .iter()
        .take_while(|&&c| ascii(c).is_ascii_digit())
        .count();
    let marker = *text.get(digits)?;
    let matched = match digits {
        0 => matches!(marker, 42 | 43 | 45),
        1..=9 => matches!(marker, 41 | 46),
        _ => false,
    };
    (matched && text.get(digits + 1).is_none_or(|&ch| space(ch))).then_some((digits + 1, marker))
}

fn line_group(
    source: &[u16],
    records: &mut Vec<Record>,
    first: Line,
    marker: u16,
    indent: usize,
    depth: usize,
) -> Result<usize> {
    if depth > 32 {
        return Err(Fallback::Context);
    }
    let quote = marker == 62;
    let mut quote_depth = 0;
    let mut line = first;
    let owner = records.len();
    push(
        records,
        first.record(if quote { Kind::Quote } else { Kind::List }),
    )?;
    loop {
        let text = &source[line.start + indent..line.end];
        let mut body;
        let mut child_indent = 0;
        let mut checked = 0;
        if quote {
            body = line.start;
            let mut depth = 0;
            while body < line.end && source[body] == 62 {
                body += 1;
                depth += 1;
                if body < line.end && space(source[body]) {
                    body += 1;
                }
            }
            // A changing prefix can end a paragraph or start a lazy continuation.
            if depth > 32 || (quote_depth != 0 && quote_depth != depth) {
                return Err(Fallback::Context);
            }
            quote_depth = depth;
            checked = depth;
        } else {
            let (width, _) = item_marker(text).ok_or(Fallback::Context)?;
            if text.get(width) != Some(&32) {
                return Err(Fallback::Context);
            }
            child_indent = indent + width + 1;
            body = line.start + child_indent;
            let value = &source[body..line.end];
            if let [91, ch @ (32 | 88 | 120), 93, 32, ..] = value {
                checked = if *ch == 32 { 1 } else { 2 };
                body += 4;
            }
        }
        let value = &source[body..line.end];
        if value.is_empty()
            || definition(value)
            || contextual(value)
            || rule(value)
            || heading(value) > 0
            || value[0] == 60
            || matches!(value[0], 96 | 126) && run(value, value[0]) >= 3
        {
            return Err(Fallback::Context);
        }
        let mut part = line.record(Kind::Item);
        part.body_start = body as u32;
        // An unindented continuation belongs to the open item's paragraph.
        while !quote && indent == 0 && line.next < source.len() {
            let next = Line::read(source, line.next);
            let tail = &source[next.start..next.end];
            if tail.is_empty() || contextual(tail) || rule(tail) || heading(tail) > 0
                || matches!(tail[0], 60 | 45 | 96 | 126) || tail.contains(&124) {
                break;
            }
            line = next;
            part.end = line.end as u32;
            part.next = line.next as u32;
        }
        part.body_end = trim_end(source, body, line.end) as u32;
        part.argument = checked;
        part.start += indent as u32;
        push(records, part)?;
        // Nested groups follow their parent paragraph in preorder. Only the
        // outer group is a restart point for incremental scans.
        if !quote && line.next < source.len() {
            let child = Line::read(source, line.next);
            let tail = &source[child.start..child.end];
            if run(tail, 32) == child_indent {
                let content = &tail[child_indent..];
                if let Some((width, style)) = item_marker(content) {
                    // Only an ordered list starting at one interrupts a paragraph.
                    if rule(content) || width > 1 && &content[..width - 1] != [49] {
                        return Err(Fallback::Context);
                    }
                    let nested = records.len();
                    line.next = line_group(source, records, child, style, child_indent, depth + 1)?;
                    line.end = records[nested].end as usize;
                }
            }
        }
        if line.next == source.len() {
            break;
        }
        let next = Line::read(source, line.next);
        let tail = &source[next.start..next.end];
        let same = |t: &[u16]| {
            if quote {
                t.first() == Some(&62)
            } else {
                item_marker(t).is_some_and(|(_, ch)| ch == marker)
            }
        };
        if tail.iter().copied().all(space) {
            if !quote {
                let mut after = next.next;
                while after < source.len() {
                    let following = Line::read(source, after);
                    let t = &source[after..following.end];
                    if !t.iter().copied().all(space) {
                        if space(t[0]) || same(t) {
                            return Err(Fallback::Context);
                        }
                        break;
                    }
                    after = following.next;
                }
            }
            break;
        }
        if indent > 0 && run(tail, 32) < indent {
            break;
        }
        let tail = &tail[indent..];
        if rule(tail) || heading(tail) > 0 || tail[0] == 60 {
            if indent > 0 {
                return Err(Fallback::Context);
            }
            break;
        }
        if !same(tail) {
            if indent == 0 && (item_marker(tail).is_some() || tail[0] == 62) {
                break;
            }
            return Err(Fallback::Context);
        }
        line = next;
    }
    records[owner].body_start += indent as u32;
    records[owner].end = line.end as u32;
    records[owner].next = line.next as u32;
    records[owner].argument = (records.len() - owner - 1) as u32;
    Ok(line.next)
}

#[derive(Clone, Copy)]
#[repr(u32)]
enum RegionReason {
    List = 1,
    Quote = 2,
    Table = 3,
    Indent = 4,
    Context = 5,
    Fence = 6,
}

// Bound a Markdown fragment at a blank run. Indented continuations
// and subsequent items can belong to the same loose list. Reject syntax
// whose interpretation can extend across this boundary.
fn markdown_region(source: &[u16], first: Line, reason: RegionReason) -> Result<Record> {
    let head = &source[first.start..first.end];
    let marker = item_marker(&head[run(head, 32)..]).map(|(_, style)| style);
    let mut last = first;
    let mut at = first.start;
    let mut gap = false;
    while at < source.len() {
        let line = Line::read(source, at);
        let text = &source[at..line.end];
        if text.iter().copied().all(space) {
            gap = true;
        } else {
            // Context can start in an ordinary paragraph and include a
            // list or quote that interrupts it. The first line then has no
            // marker, so a blank followed by another marker is not proof
            // the owner ended. Retain the whole possible continuation.
            let contextual_continuation = matches!(reason, RegionReason::Context)
                && (item_marker(text).is_some() || text[0] == 62);
            if gap && !space(text[0]) && !contextual_continuation
                && !item_marker(text).is_some_and(|(_, style)| Some(style) == marker)
            {
                break;
            }
            if text.contains(&60) || text.windows(3).any(|w| w == [96; 3] || w == [126; 3])
                || text.windows(2).any(|w| w == [36, 36] || w == [92, 91] || w == [93, 58])
            {
                return Err(Fallback::Context);
            }
            last = line;
            gap = false;
        }
        at = line.next;
    }
    let mut region = Line { start: first.start, ..last }.record(Kind::Region);
    region.argument = reason as u32;
    Ok(region)
}

fn table_row(
    source: &[u16],
    records: &mut Vec<Record>,
    line: Line,
    delimiter: bool,
) -> Result<usize> {
    if source[line.start] != 124 || source[line.end - 1] != 124 {
        return Err(Fallback::Context);
    }
    let mut left = line.start;
    let mut count = 0;
    let mut at = left + 1;
    while at < line.end {
        if source[at] == 92 {
            at += 2;
            continue;
        }
        if source[at] == 124 {
            let mut start = left + 1;
            while start < at && space(source[start]) {
                start += 1;
            }
            let end = trim_end(source, start, at);
            let mut cell = Line {
                start: left,
                end: at + usize::from(at + 1 == line.end),
                next: at + 1,
            }
            .record(Kind::Cell);
            cell.body_start = start as u32;
            cell.body_end = end as u32;
            let value = &source[start..end];
            if delimiter {
                let l = value.first() == Some(&58);
                let r = value.last() == Some(&58);
                if value.len() <= usize::from(l) + usize::from(r)
                    || !value[usize::from(l)..value.len() - usize::from(r)]
                        .iter()
                        .all(|&c| c == 45)
                {
                    return Err(Fallback::Context);
                }
                cell.argument = u32::from(l) + 2 * u32::from(r);
            } else if value.starts_with(&[123, 123])
                && !value.contains(&92)
                && interpolation_end(source, start + 2, end) == Some(end)
            {
                cell.argument = 6; // A complete, unescaped interpolation.
            } else if value.len() >= 3 && value[0] == 96 && value[value.len() - 1] == 96
                && !value[1..value.len() - 1].iter().any(|&c| matches!(c, 0 | 92 | 96))
                && !(value[1] == 32 && value[value.len() - 2] == 32) {
                cell.argument = 5; // Single code span without normalization.
            } else if !value.iter().enumerate().any(|(i, &c)| {
                matches!(ascii(c), 0 | b'*' | b'_' | b'~' | 96 | b'$' | b'\\' | b'[' | b']'
                    | b'<' | b'&' | b'@' | b'{') || possible_url(&value[i..])
            }) {
                cell.argument = 4; // Literal text.
            }
            push(records, cell)?;
            count += 1;
            left = at;
        }
        at += 1;
    }
    if count == 0 || left + 1 != line.end {
        return Err(Fallback::Context);
    }
    Ok(count)
}

fn table(source: &[u16], records: &mut Vec<Record>, first: Line) -> Result<usize> {
    let owner = records.len();
    push(records, first.record(Kind::Table))?;
    let cols = table_row(source, records, first, false)?;
    let mut line = Line::read(source, first.next);
    if line.start == line.end || table_row(source, records, line, true)? != cols {
        return Err(Fallback::Context);
    }
    records[owner].body_start = line.start as u32;
    records[owner].body_end = line.next as u32;
    while line.next < source.len() {
        let next = Line::read(source, line.next);
        let text = &source[next.start..next.end];
        if text.iter().copied().all(space) || text[0] == 60 || heading(text) > 0 || rule(text)
            || matches!(text[0], 96 | 126) && run(text, text[0]) >= 3 {
            break;
        }
        if table_row(source, records, next, false)? != cols {
            return Err(Fallback::Context);
        }
        line = next;
    }
    records[owner].end = line.end as u32;
    records[owner].next = line.next as u32;
    records[owner].body_end = (records[owner].body_end).min(line.end as u32);
    records[owner].argument = cols as u32;
    Ok(line.next)
}

fn display_math(source: &[u16], first: Line) -> Result<Record> {
    let mut line = first;
    let mut at = first.start + 2;
    let close = if source[first.start] == 92 { [92, 93] } else { [36, 36] };
    loop {
        while at + 1 < line.end {
            if source[at..].starts_with(&close) {
                if !source[at + 2..line.end].iter().copied().all(space) || at - first.start > 50_002
                {
                    return Err(Fallback::Context);
                }
                let mut record = line.record(Kind::Math);
                record.start = first.start as u32;
                record.body_start = (first.start + 2) as u32;
                record.body_end = at as u32;
                return Ok(record);
            }
            at += if source[at] == 92 { 2 } else { 1 };
        }
        if line.next == source.len() {
            return Err(Fallback::Context);
        }
        line = Line::read(source, line.next);
        at = line.start;
    }
}

fn contextual(text: &[u16]) -> bool {
    if space(text[0]) || text[0] == 0xfeff || text[0] == 124 {
        return true;
    }
    match ascii(text[0]) {
        b'>' | b'=' => true,
        b'*' | b'-' | b'+' => text.len() == 1 || space(text[1]),
        b'$' => text.get(1) == Some(&36),
        b'0'..=b'9' => {
            let digits = text
                .iter()
                .take_while(|&&c| ascii(c).is_ascii_digit())
                .count();
            digits <= 9
                && matches!(text.get(digits), Some(41 | 46))
                && (digits + 1 == text.len() || space(text[digits + 1]))
        }
        _ => false,
    }
}

// Preserve raw line endings; the adapter removes exactly four spaces on
// each content line. Leave tab expansion and ambiguous continuations to
// the shared document grammar. Trailing blank lines belong to the next run.
fn indented_code(source: &[u16], first: Line) -> Result<Record> {
    let mut end = first;
    let mut at = first.next;
    while at < source.len() {
        let line = Line::read(source, at);
        let text = &source[at..line.end];
        if !text.is_empty() {
            if text.iter().copied().all(space) {
                return Err(Fallback::Context);
            }
            if !text.starts_with(&[32; 4]) {
                // Even across blank lines, an item marker after indented code
                // can be paragraph text. Let the document grammar decide.
                if space(text[0]) || item_marker(text).is_some() {
                    return Err(Fallback::Context);
                }
                break;
            }
            end = line;
        }
        at = line.next;
    }
    let mut code = end.record(Kind::IndentedCode);
    code.start = first.start as u32;
    code.body_start = (first.start + 4) as u32;
    Ok(code)
}

// A definition is a candidate only at a block boundary. The adapter
// validates labels, destinations, titles, nesting and document-wide use.
fn definition(text: &[u16]) -> bool {
    text.first() == Some(&91) && text.windows(2).any(|pair| pair == [93, 58])
}

// Carry unambiguous single-line tag spans over the arena, avoiding a
// second character scan in JS. The low 20 bits hold the absolute end
// (source <= 1,000,000 units); the two flags precede the attribute count.
fn name_end(text: &[u16], mut at: usize) -> Option<usize> {
    let start = at;
    if !matches!(text.get(at), Some(97..=122)) {
        return None;
    }
    while let Some(unit) = text.get(at) {
        match unit {
            97..=122 | 48..=57 => at += 1,
            45 if matches!(text.get(at + 1), Some(97..=122 | 48..=57)) => at += 1,
            _ => break,
        }
    }
    (at - start <= 128).then_some(at)
}

fn scan_tag(text: &[u16], base: usize, records: &mut Vec<Record>) -> Option<()> {
    let token = records.len() - 1;
    let closing = text.get(1) == Some(&47);
    let from = if closing { 2 } else { 1 };
    let name = name_end(text, from)?;
    // Header recognition can consume more than one line.
    if text[from..name] == [116, 104, 101, 109, 101] {
        return None;
    }
    let mut at = name;
    loop {
        let before = at;
        while text.get(at).is_some_and(|unit| space(*unit)) {
            at += 1;
        }
        let empty = text.get(at) == Some(&47);
        if empty {
            if closing {
                return None;
            }
            at += 1;
        }
        if text.get(at) == Some(&62) {
            let count = (records.len() - token) as u32;
            let header = &mut records[token];
            header.body_start = (base + from) as u32;
            header.body_end = (base + name) as u32;
            header.argument = (count << 22) | ((empty as u32) << 21)
                | ((closing as u32) << 20) | (base + at + 1) as u32;
            return Some(());
        }
        if empty || closing || before == at || records.len() >= MAX_RECORDS || records.len() - token > 64 {
            return None;
        }
        let start = at;
        at = name_end(text, at)?;
        let end = at;
        if text.get(at) != Some(&61) {
            return None;
        }
        let quote = *text.get(at + 1)?;
        if !matches!(quote, 34 | 39) {
            return None;
        }
        at += 2;
        let value = at;
        while *text.get(at)? != quote {
            // Quoted strings inside interpolations may contain the outer
            // delimiter. Keep entity decoding in the shared tag reader.
            if text[at] == 123 && text.get(at + 1) == Some(&123) {
                at = interpolation_end(text, at + 2, text.len())?;
            } else {
                at += 1;
            }
        }
        if text[value..at].contains(&38) {
            return None;
        }
        records.push(Record {
            kind: Kind::Attribute,
            start: (base + start) as u32,
            end: (base + end) as u32,
            next: (base + at + 1) as u32,
            body_start: (base + value) as u32,
            body_end: (base + at) as u32,
            argument: 0,
        });
        at += 1;
    }
}

// A same-line pair can share the text/interpolation arena with a normal
// paragraph. Do not speculate across a block marker or a nested tag.
// The schema, container shape and surrounding blocks are still checked by
// the adapter. The top bit indicates an extra text record after attributes.
fn paired_text(source: &[u16], line: Line, token: usize, records: &mut Vec<Record>) {
    let header = &records[token];
    if header.argument & 0x300000 != 0 {
        return;
    }
    let from = (header.argument & 0xfffff) as usize;
    let name = &source[header.body_start as usize..header.body_end as usize];
    if from + name.len() + 3 >= line.end || source[line.end - 1] != 62 {
        return;
    }
    let to = line.end - name.len() - 3;
    if !matches!(source[from], 65..=90 | 97..=122 | 123 | 0x3400..=0x9fff)
        || space(source[to - 1]) || !source[to..].starts_with(&[60, 47])
        || &source[to + 2..line.end - 1] != name || source[from..to].contains(&60)
    {
        return;
    }
    let mark = records.len();
    let body = Line { start: from, end: to, next: to };
    if text_block(source, records, body, from, to, 0).is_ok()
        && matches!(records[mark].kind, Kind::TextBlock)
    {
        records[token].argument |= 1 << 31;
    } else {
        records.truncate(mark);
    }
}

// Only outer records can restart the scanner. Inline records, table cells
// and list items belong to their owner and are always replaced together.
#[derive(Default)]
pub struct Checkpoints {
    starts: Vec<usize>,
    pub reused: usize,
    pub active_offset: usize,
}

impl Checkpoints {
    pub fn clear(&mut self) {
        self.starts.clear();
        self.reused = 0;
        self.active_offset = 0;
    }
}

impl Record {
    fn relocate(&mut self, delta: i32) {
        self.start = self.start.wrapping_add_signed(delta);
        self.end = self.end.wrapping_add_signed(delta);
        self.next = self.next.wrapping_add_signed(delta);
        self.body_start = self.body_start.wrapping_add_signed(delta);
        self.body_end = self.body_end.wrapping_add_signed(delta);
        // Fence info and the low 20 bits of a scanned tag carry offsets.
        // The source limit keeps the tag flags above those bits intact.
        if matches!(self.kind, Kind::Code | Kind::Tag) && self.argument != 0 {
            self.argument = self.argument.wrapping_add_signed(delta);
        }
    }
}

pub fn parse(source: &[u16], records: &mut Vec<Record>, checkpoints: &mut Checkpoints) -> Result<()> {
    records.clear();
    checkpoints.clear();
    scan(source, records, checkpoints, 0, |_| false)
}

pub fn reparse(
    source: &[u16], records: &mut Vec<Record>, checkpoints: &mut Checkpoints,
    from: usize, old_end: usize, new_end: usize,
) -> Result<()> {
    if checkpoints.starts.is_empty() || from == 0 || source.first() == Some(&0xfeff) {
        return parse(source, records, checkpoints);
    }
    let starts = &checkpoints.starts;
    // A paragraph can look ahead two lines for a table. Lists and indented
    // code can inspect the first nonblank line after a whole blank run.
    let restart = starts.partition_point(|&i| (records[i].start as usize) < from).saturating_sub(3);
    let offset = records[starts[restart]].start as usize;
    let tail = starts.partition_point(|&i| (records[i].start as usize) < old_end);
    // Parse the damaged window separately. Keep the suffix in its arena:
    // an equal-width replacement normally touches no suffix bytes at all.
    let first = starts[restart];
    let mut window = Vec::new();
    let mut local = Checkpoints::default();
    let delta = new_end as i32 - old_end as i32;
    let mut cursor = tail;
    let mut resume = starts.len();
    let outcome = scan(source, &mut window, &mut local, offset, |at| {
        if at < new_end { return false; }
        let old_at = at - new_end + old_end;
        while cursor < starts.len() {
            let start = records[starts[cursor]].start as usize;
            if start >= old_at {
                if start == old_at { resume = cursor; }
                return start == old_at;
            }
            cursor += 1;
        }
        false
    });
    checkpoints.active_offset = local.active_offset;
    outcome?;
    let old_suffix = starts.get(resume).copied().unwrap_or(records.len());
    let new_suffix = first + window.len();
    let retained = records.len() - old_suffix;
    if new_suffix + retained > MAX_RECORDS { return Err(Fallback::Capacity); }
    checkpoints.reused = first + retained;
    let suffix_checkpoint = restart + local.starts.len();
    records.splice(first..old_suffix, window);
    checkpoints.starts.splice(restart..resume, local.starts.into_iter().map(|i| first + i));
    if old_suffix != new_suffix {
        for index in &mut checkpoints.starts[suffix_checkpoint..] {
            *index = new_suffix + (*index - old_suffix);
        }
    }
    if delta != 0 {
        for record in &mut records[new_suffix..] { record.relocate(delta); }
    }
    Ok(())
}

fn scan(
    source: &[u16], records: &mut Vec<Record>, checkpoints: &mut Checkpoints,
    mut offset: usize, mut aligned: impl FnMut(usize) -> bool,
) -> Result<()> {
    if offset == 0 && source.first() == Some(&0xfeff) {
        push(records, Line { start: 0, end: 1, next: 1 }.record(Kind::Blank))?;
        offset = 1;
    }
    'blocks: while offset < source.len() {
        checkpoints.active_offset = offset;
        if aligned(offset) { break; }
        checkpoints.starts.push(records.len());
        let mut line = Line::read(source, offset);
        let text = &source[offset..line.end];
        if text.iter().copied().all(space) {
            while line.next < source.len() {
                let next = Line::read(source, line.next);
                if !source[next.start..next.end].iter().copied().all(space) {
                    break;
                }
                line.end = next.end;
                line.next = next.next;
            }
            push(records, line.record(Kind::Blank))?;
        } else if text.starts_with(&[32; 4]) {
            let code = indented_code(source, line)?;
            line.next = code.next as usize;
            push(records, code)?;
        } else if definition(text) {
            let next = Line::read(source, line.next);
            let tail = &source[next.start..next.end];
            if !tail.iter().copied().all(space) && !definition(tail) {
                return Err(Fallback::Context);
            }
            push(records, line.record(Kind::Definition))?;
        } else if text[0] == 60 {
            push(records, line.record(Kind::Tag))?;
            let header = records.len();
            if scan_tag(text, offset, records).is_none() {
                records.truncate(header);
            } else {
                paired_text(source, line, header - 1, records);
            }
        } else if matches!(text[0], 96 | 126) && run(text, text[0]) >= 3 {
            let width = run(text, text[0]);
            let record = match fence(source, line, width) {
                Ok(code) => code,
                // A verified opening delimiter still owns its body even if
                // the shared grammar must decode the info or close at EOF.
                Err(Fallback::Fence) if !text[width..].iter().any(|&c|
                    matches!(c, 0x2028 | 0x2029) || text[0] == 96 && c == 96) => {
                    let mut at = line.next;
                    let mut last = line;
                    while at < source.len() {
                        last = Line::read(source, at);
                        let tail = &source[at..last.end];
                        let indent = run(tail, 32);
                        let count = run(&tail[indent..], text[0]);
                        if indent <= 3 && count >= width
                            && tail[indent + count..].iter().copied().all(space) { break; }
                        at = last.next;
                    }
                    let mut region = Line { start: offset, ..last }.record(Kind::Region);
                    region.argument = RegionReason::Fence as u32;
                    region
                }
                Err(reason) => return Err(reason),
            };
            line.next = record.next as usize;
            push(records, record)?;
        } else if rule(text) {
            push(records, line.record(Kind::Rule))?;
        } else if matches!(text[0], 124 | 62) || item_marker(text).is_some() {
            let mark = records.len();
            let (reason, result) = match text[0] {
                124 => (RegionReason::Table, table(source, records, line)),
                62 => (RegionReason::Quote, line_group(source, records, line, 62, 0, 0)),
                _ => {
                    let (_, marker) = item_marker(text).ok_or(Fallback::Context)?;
                    (RegionReason::List, line_group(source, records, line, marker, 0, 0))
                }
            };
            line.next = match result {
                Err(Fallback::Context) => {
                    records.truncate(mark);
                    let region = markdown_region(source, line, reason)?;
                    let next = region.next as usize;
                    push(records, region)?;
                    next
                }
                other => other?,
            };
        } else if text.starts_with(&[36, 36]) || text.starts_with(&[92, 91]) {
            let math = display_math(source, line)?;
            line.next = math.next as usize;
            push(records, math)?;
        } else if heading(text) > 0 {
            let depth = heading(text);
            let mut start = offset + depth;
            while start < line.end && space(source[start]) {
                start += 1;
            }
            let mut end = trim_end(source, start, line.end);
            let mut hashes = end;
            while hashes > start && source[hashes - 1] == 35 {
                hashes -= 1;
            }
            if hashes == start || (hashes < end && space(source[hashes - 1])) {
                end = trim_end(source, start, hashes);
            }
            text_block(source, records, line, start, end, depth)?;
        } else if text[0] == 32 && !text.contains(&9) {
            let region = markdown_region(source, line, RegionReason::Indent)?;
            line.next = region.next as usize;
            push(records, region)?;
        } else {
            if contextual(text) {
                return Err(Fallback::Context);
            }
            let mut depth = 0;
            let mut content_end = line.end;
            let mut previous_pipe = text.contains(&124);
            while line.next < source.len() {
                let next = Line::read(source, line.next);
                let tail = &source[next.start..next.end];
                if tail.is_empty()
                    || tail.iter().copied().all(space)
                    || heading(tail) > 0
                    || tail[0] == 60
                {
                    break;
                }
                if tail.starts_with(&[92, 91]) || matches!(tail[0], 96 | 126) && run(tail, tail[0]) >= 3 {
                    break;
                }
                let underline = trim_end(source, next.start, next.end) - next.start;
                if matches!(tail[0], 45 | 61) && run(tail, tail[0]) == underline {
                    depth = if tail[0] == 61 { 1 } else { 2 };
                    line.end = next.end;
                    line.next = next.next;
                    break;
                }
                // Setext was checked above. A thematic break interrupts
                // this paragraph, including underscore and spaced markers.
                if rule(tail) { break; }
                let pipe = tail.contains(&124);
                if contextual(tail) || tail[0] == 45
                    || pipe && (previous_pipe
                        || source[next.next..Line::read(source, next.next).end].contains(&124)) {
                    if pipe && previous_pipe || tail[0] == 32 {
                        let reason = if pipe && previous_pipe { RegionReason::Table } else { RegionReason::Indent };
                        let region = markdown_region(source, Line::read(source, offset), reason)?;
                        offset = region.next as usize;
                        push(records, region)?;
                        continue 'blocks;
                    }
                    let region = markdown_region(source, Line::read(source, offset), RegionReason::Context)?;
                    offset = region.next as usize;
                    push(records, region)?;
                    continue 'blocks;
                }
                previous_pipe = pipe;
                content_end = next.end;
                line.end = next.end;
                line.next = next.next;
            }
            text_block(
                source,
                records,
                line,
                offset,
                trim_end(source, offset, content_end),
                depth,
            )?;
        }
        offset = line.next;
    }
    Ok(())
}

pub mod plan;
