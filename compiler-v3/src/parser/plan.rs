//! Compact records for complete component subtrees. Root Markdown stays
//! with the reference-aware host; no user content is turned into code.
use super::{Kind, Record};

pub type Op = [u32; 7];
struct Plan<'a> {
    src: &'a [u16],
    blocks: &'a [Record],
    forms: &'a [u8],
    ops: &'a mut Vec<Op>,
    pending: Vec<usize>,
    serial: u32,
    cursor: usize,
}

impl Plan<'_> {
    fn open(&mut self, kind: u32, start: u32, end: u32, arg: usize) -> Option<usize> {
        let ix = self.ops.len();
        if ix >= 16_384 {
            return None;
        }
        self.ops.push([kind, 0, start, end, 0, arg as u32, 0]);
        Some(ix)
    }
    fn close(&mut self, ix: usize) {
        self.ops[ix][4] = self.ops.len() as u32;
        self.pending.push(ix);
    }
    fn assign(&mut self, first: usize) {
        for ix in self.pending.drain(first..) {
            self.ops[ix][1] = self.serial;
            self.serial += 1;
        }
    }
    fn text(&mut self, inline: bool) -> Option<()> {
        let b = &self.blocks[self.cursor];
        if b.argument != 0 || b.body_start == b.body_end {
            return None;
        }
        let p = if inline {
            None
        } else {
            Some(self.open(1, b.start, b.end, 0)?)
        };
        let mut start = b.body_start;
        self.cursor += 1;
        while let Some(item) = self.blocks.get(self.cursor) {
            if !matches!(item.kind, Kind::Interpolation) {
                break;
            }
            if start < item.start {
                let ix = self.open(2, start, item.start, 0)?;
                self.close(ix);
            }
            let ix = self.open(3, item.start, item.end, 0)?;
            self.ops[ix][1] = self.serial;
            self.serial += 1;
            start = item.end;
            self.cursor += 1;
        }
        if start < b.body_end {
            let ix = self.open(2, start, b.body_end, 0)?;
            self.close(ix);
        }
        if let Some(ix) = p {
            self.close(ix);
        }
        Some(())
    }
    fn table(&mut self) -> Option<()> {
        let b = &self.blocks[self.cursor];
        let table = self.open(5, b.start, b.end, self.cursor)?;
        self.cursor += 1;
        let mut row = b.start;
        while row < b.end {
            let separator = row == b.body_start;
            let ix = if !separator {
                self.open(6, row, 0, 0)?
            } else {
                self.ops[table][6] = self.cursor as u32;
                0
            };
            let mut stop = row;
            for _ in 0..b.argument {
                let cell = self.blocks.get(self.cursor)?;
                if !matches!(cell.kind, Kind::Cell) {
                    return None;
                }
                stop = cell.end;
                self.cursor += 1;
                if separator {
                    continue;
                }
                let n = self.open(7, cell.start, stop, 0)?;
                if cell.argument == 6 {
                    let y = self.open(3, cell.body_start, cell.body_end, 0)?;
                    self.ops[y][1] = self.serial;
                    self.serial += 1;
                } else if cell.argument == 4 {
                    if cell.body_start != cell.body_end {
                        let y = self.open(2, cell.body_start, cell.body_end, 0)?;
                        self.close(y);
                    }
                } else {
                    return None;
                }
                self.close(n);
            }
            if !separator {
                self.ops[ix][3] = stop;
                self.close(ix);
            }
            if stop <= row {
                return None;
            }
            row = stop
                + if self.src.get(stop as usize) == Some(&13) {
                    2
                } else {
                    1
                };
        }
        self.close(table);
        Some(())
    }
    fn tag(&mut self, depth: usize) -> Option<()> {
        if depth >= 100 {
            return None;
        }
        let pos = self.cursor;
        let b = self.blocks.get(pos)?;
        let form = self.forms[pos];
        if form == 0 || b.argument & 0x100000 != 0 {
            return None;
        }
        let first = self.pending.len();
        let paired = b.argument >> 31 != 0;
        let tag_end = b.argument & 0xfffff;
        let inline = form == 3;
        if inline && (depth == 0 || !paired) {
            return None;
        }
        let paragraph = if inline {
            Some(self.open(1, b.start, b.end, 0)?)
        } else {
            None
        };
        let n = self.open(0, b.start, tag_end, pos)?;
        self.cursor += ((b.argument & 0x7fffffff) >> 22) as usize;
        if paired {
            if form == 1 || self.src[b.start as usize..b.end as usize].contains(&91) {
                return None;
            }
            self.text(inline)?;
            self.ops[n][3] = b.end;
        } else {
            if tag_end != b.end {
                return None;
            }
            if form == 2 {
                if b.argument & 0x200000 != 0 {
                    return None;
                }
                let mut prior_blank = true;
                loop {
                    let child = self.blocks.get(self.cursor)?;
                    match child.kind {
                        Kind::Blank => self.cursor += 1,
                        Kind::Tag if child.argument & 0x100000 != 0 => {
                            if child.argument & 0xfffff != child.end
                                || self.src[b.body_start as usize..b.body_end as usize]
                                    != self.src[child.body_start as usize..child.body_end as usize]
                            {
                                return None;
                            }
                            self.ops[n][3] = child.end;
                            self.cursor += 1;
                            break;
                        }
                        Kind::Tag => {
                            let inline_child = self.forms[self.cursor] == 3;
                            if inline_child && !prior_blank {
                                return None;
                            }
                            self.tag(depth + 1)?;
                            if inline_child {
                                let next = self.blocks.get(self.cursor)?;
                                if !matches!(next.kind, Kind::Blank)
                                    && !(matches!(next.kind, Kind::Tag)
                                        && next.argument & 0x100000 != 0
                                        && next.end - next.start == b.body_end - b.body_start + 3)
                                {
                                    return None;
                                }
                            }
                        }
                        Kind::TextBlock => {
                            if self.src[child.start as usize..child.end as usize].contains(&91) {
                                return None;
                            }
                            self.text(false)?;
                        }
                        Kind::Table => {
                            if self.src[child.start as usize..child.end as usize].contains(&91) {
                                return None;
                            }
                            self.table()?;
                        }
                        Kind::Math => {
                            if self.src[child.start as usize..child.end as usize].contains(&91) {
                                return None;
                            }
                            let m = self.open(4, child.start, child.body_end + 2, 0)?;
                            self.ops[m][1] = self.serial;
                            self.serial += 1;
                            self.cursor += 1;
                        }
                        _ => return None,
                    }
                    prior_blank = matches!(child.kind, Kind::Blank);
                }
            }
        }
        self.assign(first);
        self.serial += inline as u32;
        self.ops[n][1] = self.serial;
        self.serial += 1;
        self.ops[n][4] = self.ops.len() as u32;
        if let Some(p) = paragraph {
            self.close(p);
        }
        Some(())
    }
}

pub fn build(src: &[u16], blocks: &[Record], forms: &[u8], ops: &mut Vec<Op>) -> Option<()> {
    ops.clear();
    if blocks.len() != forms.len() {
        return None;
    }
    let mut p = Plan {
        src,
        blocks,
        forms,
        ops,
        pending: Vec::new(),
        serial: 0,
        cursor: 0,
    };
    while let Some(b) = blocks.get(p.cursor) {
        if !matches!(b.kind, Kind::Tag) {
            p.cursor += 1;
            continue;
        }
        let ix = p.open(8, b.start, b.end, p.cursor)?;
        p.serial = 0;
        p.tag(0)?;
        if !p.pending.is_empty() {
            return None;
        }
        p.ops[ix][1] = p.serial;
        p.ops[ix][4] = p.ops.len() as u32;
        p.ops[ix][6] = p.cursor as u32;
    }
    Some(())
}
