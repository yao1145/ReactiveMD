//! R5 prototype: one known pure formula, never a public evaluator.
//! The host provides only homogeneous numeric columns, checked row limits
//! and scalar inputs. Source/diagnostic offsets belong to the shared parser.
use std::cell::RefCell;

thread_local! {
    static DATA: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn version() -> u32 {
    1
}

#[no_mangle]
pub extern "C" fn prepare(rows: usize, columns: usize) -> *mut f64 {
    if !matches!((columns, rows), (1, 1..=10_000) | (2, 1..=1_000)) {
        return std::ptr::null_mut();
    }
    DATA.with_borrow_mut(|values| {
        values.resize(rows * columns, 0.0);
        values.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn evaluate(rows: usize, columns: usize, discount: f64) -> i32 {
    DATA.with_borrow_mut(|values| {
        if !matches!((columns, rows), (1, 1..=10_000) | (2, 1..=1_000))
            || rows * columns != values.len()
        {
            return -1;
        }
        for row in 0..rows {
            let rate = if columns == 1 {
                discount
            } else {
                values[rows + row]
            };
            let price = values[row];
            if !price.is_finite() || !rate.is_finite() {
                return -2 - (2 * row) as i32;
            }
            let total = price * (1.0 - rate / 100.0);
            if !total.is_finite() {
                return -3 - (2 * row) as i32;
            }
            // Overwrite the price column: no second Wasm buffer or growth.
            values[row] = total;
        }
        rows as i32
    })
}
