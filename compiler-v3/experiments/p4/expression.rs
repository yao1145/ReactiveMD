//! R1: numeric document-function grammar. The shared compiler still owns
//! identifier resolution, arity/type budgets, diagnostics and evaluation.
use super::{ascii, record, Fallible, Words};

const IDENT: u8 = 1;
const NUMBER: u8 = 2;
const STRING: u8 = 4;

#[derive(Clone, Copy)]
struct Token {
    kind: u8,
    from: usize,
    to: usize,
}

fn lex(text: &[u16], out: &mut Words) -> Fallible<Vec<Token>> {
    let mut tokens = Vec::new();
    let c = |at| ascii(text, at);
    let mut i = 0;
    while i < text.len() {
        if c(i).is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if tokens.len() >= 4096 {
            return Err(-3);
        }
        let from = i;
        let first = c(i);
        let kind;
        if first.is_ascii_alphabetic() || first == b'_' {
            kind = IDENT;
            i += 1;
            while c(i).is_ascii_alphanumeric() || c(i) == b'_' {
                i += 1;
            }
        } else if first.is_ascii_digit() || (first == b'.' && c(i + 1).is_ascii_digit()) {
            kind = NUMBER;
            while c(i).is_ascii_digit() {
                i += 1;
            }
            if c(i) == b'.' {
                i += 1;
                while c(i).is_ascii_digit() {
                    i += 1;
                }
            }
            if matches!(c(i), b'e' | b'E') {
                i += 1;
                if matches!(c(i), b'+' | b'-') {
                    i += 1;
                }
                if !c(i).is_ascii_digit() {
                    return Err(-2);
                }
                while c(i).is_ascii_digit() {
                    i += 1;
                }
            }
        } else if matches!(first, b'\'' | b'"') {
            kind = STRING;
            i += 1;
            while i < text.len() && c(i) != first {
                if matches!(c(i), b'\\' | b'\r' | b'\n') {
                    return Err(-1);
                }
                i += 1;
            }
            if i == text.len() {
                return Err(-2);
            }
            i += 1;
        } else if b"+-*/%(),".contains(&first) {
            kind = first;
            i += 1;
        } else {
            return Err(-1);
        }
        record(out, if kind < 5 { kind as u32 } else { 3 }, from, i, 0)?;
        tokens.push(Token { kind, from, to: i });
    }
    Ok(tokens)
}

struct Parser<'a> {
    tokens: &'a [Token],
    at: usize,
    out: &'a mut Words,
}

impl Parser<'_> {
    fn peek(&self) -> u8 {
        self.tokens.get(self.at).map_or(0, |token| token.kind)
    }

    fn next(&mut self) -> Fallible<Token> {
        let token = *self.tokens.get(self.at).ok_or(-2)?;
        self.at += 1;
        Ok(token)
    }

    // Postfix nodes identify actual grouping, including left associativity.
    // Argument ranges keep parentheses but exclude surrounding whitespace.
    fn expression(&mut self, min_precedence: u8, depth: usize) -> Fallible<()> {
        if depth > 96 {
            return Err(-3);
        }
        let first = self.next()?;
        match first.kind {
            IDENT if self.peek() == b'(' => {
                self.next()?;
                let mut count = 0;
                if self.peek() != b')' {
                    loop {
                        if count >= 16 {
                            return Err(-3);
                        }
                        let begin = self.tokens.get(self.at).ok_or(-2)?.from;
                        self.expression(0, depth + 1)?;
                        record(self.out, 15, begin, self.tokens[self.at - 1].to, first.from)?;
                        count += 1;
                        if self.peek() != b',' {
                            break;
                        }
                        self.next()?;
                    }
                }
                let close = self.next()?;
                if close.kind != b')' {
                    return Err(-2);
                }
                record(self.out, 16, close.from, close.to, first.from)?;
                record(self.out, 14, first.from, first.to, count)?;
            }
            IDENT => record(self.out, 10, first.from, first.to, 0)?,
            NUMBER | STRING => record(self.out, 11, first.from, first.to, 0)?,
            b'+' | b'-' => {
                self.expression(3, depth + 1)?;
                record(self.out, 12, first.from, first.to, 0)?;
            }
            b'(' => {
                self.expression(0, depth + 1)?;
                if self.next()?.kind != b')' {
                    return Err(-2);
                }
            }
            _ => return Err(-2),
        }
        loop {
            let precedence = match self.peek() {
                b'+' | b'-' => 1,
                b'*' | b'/' | b'%' => 2,
                _ => break,
            };
            if precedence < min_precedence {
                break;
            }
            let op = self.next()?;
            self.expression(precedence + 1, depth + 1)?;
            record(self.out, 13, op.from, op.to, 0)?;
        }
        Ok(())
    }
}

pub(super) fn scan(text: &[u16], out: &mut Words) -> Fallible<()> {
    let tokens = lex(text, out)?;
    let mut parser = Parser {
        tokens: &tokens,
        at: 0,
        out,
    };
    parser.expression(0, 0)?;
    if parser.at != tokens.len() {
        return Err(-2);
    }
    Ok(())
}
