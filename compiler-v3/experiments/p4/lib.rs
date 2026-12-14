//! Bounded, opt-in research binary; deliberately outside the published crate.
//! Each run borrows UTF-16 input and returns records of four u32 words.
//! An unsupported or malformed input invalidates the entire candidate result.
use std::cell::RefCell;

mod expression;
mod inline;

const MAX_UNITS: usize = 65_536;
const MAX_WORDS: usize = 131_072;
type Words = Vec<u32>;
type Fallible<T> = Result<T, i32>;

thread_local! {
    static INPUT: RefCell<Vec<u16>> = const { RefCell::new(Vec::new()) };
    static OUTPUT: RefCell<Words> = const { RefCell::new(Vec::new()) };
}

fn record(out: &mut Words, kind: u32, from: usize, to: usize, extra: usize) -> Fallible<()> {
    if out.len() + 4 > MAX_WORDS {
        return Err(-3);
    }
    out.extend([kind, from as u32, to as u32, extra as u32]);
    Ok(())
}

// Non-ASCII code units cannot alias ASCII punctuation or the end sentinel.
fn ascii(text: &[u16], at: usize) -> u8 {
    text.get(at).map_or(0, |unit| (*unit).min(255) as u8)
}

#[no_mangle]
pub extern "C" fn version() -> u32 {
    1
}

#[no_mangle]
pub extern "C" fn prepare(units: usize) -> *mut u16 {
    if units > MAX_UNITS {
        return std::ptr::null_mut();
    }
    INPUT.with_borrow_mut(|text| {
        text.resize(units, 0);
        text.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn run(mode: u32) -> i32 {
    INPUT.with_borrow(|text| {
        OUTPUT.with_borrow_mut(|out| {
            out.clear();
            let result = match mode {
                1 => expression::scan(text, out),
                2 => inline::scan(text, out),
                3 => inline::tag(text, out),
                4 => inline::pairs(text, out),
                _ => Err(-1),
            };
            match result {
                Ok(()) => out.len() as i32,
                Err(reason) => {
                    out.clear();
                    reason
                }
            }
        })
    })
}

#[no_mangle]
pub extern "C" fn output() -> *const u32 {
    OUTPUT.with_borrow(|out| out.as_ptr())
}
