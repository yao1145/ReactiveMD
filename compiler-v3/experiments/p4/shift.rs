//! R4: retained UTF-16 coordinates of a verified unmodified suffix.
//! IDs and text stay in the host. A new suffix replaces the whole store.
use std::cell::RefCell;
thread_local! {
    static RANGES: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn prepare(count: usize) -> *mut u32 {
    if !(1..=65_536).contains(&count) {
        return std::ptr::null_mut();
    }
    RANGES.with_borrow_mut(|words| {
        words.resize(count * 4, 0);
        words.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn translate(delta: i32) -> *const u32 {
    RANGES.with_borrow_mut(|words| {
        let mid = words.len() / 2;
        let (input, output) = words.split_at_mut(mid);
        for (value, result) in input.iter().zip(output.iter_mut()) {
            match value.checked_add_signed(delta) {
                Some(next) => *result = next,
                None => return std::ptr::null(),
            }
        }
        output.as_ptr()
    })
}
