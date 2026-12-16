//! Session-local UTF-16 input and a fixed-width syntax arena for the Wasm host.
mod parser;

use parser::{parse, reparse, Checkpoints, Record};
use std::cell::RefCell;

const MAX_SOURCE: usize = 1_000_000;
const ABI_VERSION: u32 = 9;

#[derive(Default)]
struct Workspace {
    source: Vec<u16>,
    records: Vec<Record>,
    checkpoints: Checkpoints,
    insertion: Vec<u16>,
    fallback_offset: usize,
    lexical: Vec<u32>,
    forms: Vec<u8>,
    ops: Vec<parser::plan::Op>,
}

thread_local! {
    static WORKSPACE: RefCell<Workspace> = RefCell::default();
}

#[no_mangle]
pub extern "C" fn abi_version() -> u32 {
    ABI_VERSION
}

#[no_mangle]
pub extern "C" fn record_size() -> usize {
    std::mem::size_of::<Record>()
}

/// The caller fills exactly length code units before calling parse_document.
#[no_mangle]
pub extern "C" fn prepare_source(length: usize) -> *mut u16 {
    WORKSPACE.with_borrow_mut(|work| {
        work.records.clear();
        work.checkpoints.clear();
        work.lexical.clear();
        work.source.clear();
        if length > MAX_SOURCE {
            return std::ptr::null_mut();
        }
        work.source.resize(length, 0);
        work.source.as_mut_ptr()
    })
}

/// A negative result rejects the block arena; the host can still index this source.
#[no_mangle]
pub extern "C" fn parse_document() -> i32 {
    WORKSPACE.with_borrow_mut(|work| {
        let result = parse(&work.source, &mut work.records, &mut work.checkpoints);
        work.finish(result)
    })
}

impl Workspace {
    fn finish(&mut self, result: Result<(), parser::Fallback>) -> i32 {
        match result {
            Ok(()) => {
                self.fallback_offset = 0;
                self.records.len() as i32
            }
            Err(reason) => {
                self.fallback_offset = self.checkpoints.active_offset;
                self.records.clear();
                self.checkpoints.clear();
                -(reason as i32)
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn prepare_edit(length: usize) -> *mut u16 {
    WORKSPACE.with_borrow_mut(|work| {
        if length > MAX_SOURCE { return std::ptr::null_mut(); }
        work.insertion.resize(length, 0);
        work.insertion.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn parse_edit(from: usize, to: usize) -> i32 {
    WORKSPACE.with_borrow_mut(|work| {
        if from > to || to > work.source.len()
            || work.source.len() - (to - from) + work.insertion.len() > MAX_SOURCE
        {
            return work.finish(Err(parser::Fallback::Capacity));
        }
        let new_end = from + work.insertion.len();
        work.source.splice(from..to, work.insertion.drain(..));
        work.lexical.clear();
        let result = reparse(&work.source, &mut work.records, &mut work.checkpoints, from, to, new_end);
        work.finish(result)
    })
}

#[no_mangle]
pub extern "C" fn reused_records() -> usize {
    WORKSPACE.with_borrow(|work| work.checkpoints.reused)
}

/// Start of the top-level candidate that could not be bounded.
#[no_mangle]
pub extern "C" fn fallback_offset() -> usize {
    WORKSPACE.with_borrow(|work| work.fallback_offset)
}

/// Borrowed until the next arena mutation.
#[no_mangle]
pub extern "C" fn records() -> *const Record {
    WORKSPACE.with_borrow(|work| work.records.as_ptr())
}

/// The shared region grammar chooses how to interpret each delimiter in
/// context. Index even escaped and opaque text so recovery can restart at
/// any offset. One word per candidate, with the high bit reserved for LF.
#[no_mangle]
pub extern "C" fn index_source() -> usize {
    WORKSPACE.with_borrow_mut(|work| {
        work.lexical.clear();
        for (at, &unit) in work.source.iter().enumerate() {
            match unit {
                10 => work.lexical.push((at as u32) | (1 << 31)),
                92 | 96 | 126 | 60 | 123 | 36 | 91 => work.lexical.push(at as u32),
                _ => {}
            }
        }
        work.lexical.len()
    })
}

#[no_mangle]
pub extern "C" fn lexical_index() -> *const u32 {
    WORKSPACE.with_borrow(|work| work.lexical.as_ptr())
}

#[no_mangle]
pub extern "C" fn prepare_forms() -> *mut u8 {
    WORKSPACE.with_borrow_mut(|w| {
        w.forms.clear();
        w.forms.resize(w.records.len(), 0);
        w.forms.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn plan_components() -> usize {
    WORKSPACE.with_borrow_mut(|w| {
        if parser::plan::build(&w.source, &w.records, &w.forms, &mut w.ops).is_some() {
            w.ops.len()
        } else { 0 }
    })
}
#[no_mangle]
pub extern "C" fn component_ops() -> *const parser::plan::Op {
    WORKSPACE.with_borrow(|w| w.ops.as_ptr())
}
