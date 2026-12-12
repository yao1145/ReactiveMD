//! Session-local UTF-16 input and a fixed-width syntax arena for the Wasm host.
mod parser;

use parser::{parse, Record};
use std::cell::RefCell;

const MAX_SOURCE: usize = 1_000_000;
const ABI_VERSION: u32 = 6;

#[derive(Default)]
struct Workspace {
    source: Vec<u16>,
    records: Vec<Record>,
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
        work.lexical.clear();
        work.source.clear();
        if length > MAX_SOURCE {
            return std::ptr::null_mut();
        }
        work.source.resize(length, 0);
        work.source.as_mut_ptr()
    })
}

/// A negative result requests a complete parse by the compatibility backend.
#[no_mangle]
pub extern "C" fn parse_document() -> i32 {
    WORKSPACE.with_borrow_mut(|work| {
        work.records.clear();
        match parse(&work.source, &mut work.records) {
            Ok(()) => work.records.len() as i32,
            Err(reason) => {
                work.records.clear();
                -(reason as i32)
            }
        }
    })
}

/// Borrowed until the next prepare_source or parse_document call.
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
