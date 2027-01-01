//! Takes keys, tokens and IP addresses out of a text.
//!
//! The text is free form (a panic's message, an error's), so this goes by
//! what a secret looks like, and rather hides too much than too little.

use std::net::{IpAddr, Ipv6Addr};

/// No key or token of ours is shorter than this.
const SECRET_LEN: usize = 16;

/// The value after one of these is hidden whatever it looks like. A name
/// counts when it ends in one: `stream_key`, `streamKey`, `CLIENT_SECRET`.
const SECRET_NAMES: [&str; 9] = [
    "key",
    "secret",
    "token",
    "passphrase",
    "password",
    "streamid",
    "authorization",
    "bearer",
    "jwk",
];

pub fn mask(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    // The next word is the value of a secret's name.
    let mut hide_next = false;
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        if let Some(tail) = after_ipv6(rest) {
            out.push_str("[ip]");
            rest = tail;
            continue;
        }
        if !is_word(c) {
            if matches!(c, ',' | ';' | '}' | '\n') {
                hide_next = false;
            }
            out.push(c);
            rest = &rest[c.len_utf8()..];
            continue;
        }
        let end = rest.find(|c| !is_word(c)).unwrap_or(rest.len());
        let (word, tail) = rest.split_at(end);
        rest = tail;
        if word.trim_end_matches('.').parse::<IpAddr>().is_ok() {
            out.push_str("[ip]");
        } else if looks_secret(word) || (hide_next && !wraps_value(word, tail)) {
            out.push_str("[secret]");
            // The rest of a base64 value, or of an address with a key in it.
            rest = tail.trim_start_matches(|c| is_word(c) || matches!(c, '/' | '='));
            hide_next = false;
        } else {
            out.push_str(word);
            hide_next = hide_next || names_secret(word, tail);
        }
    }
    out
}

/// Whether what is called `name` is a secret.
pub fn is_secret_name(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    SECRET_NAMES.iter().any(|secret| name.ends_with(secret))
}

/// What a key or a token is made of (hex, base64, a JWT), and an IPv4
/// address.
fn is_word(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '-' | '.' | '+')
}

/// What follows the IPv6 address `text` starts with.
fn after_ipv6(text: &str) -> Option<&str> {
    let end = text
        .find(|c: char| !(c.is_ascii_hexdigit() || matches!(c, ':' | '.')))
        .unwrap_or(text.len());
    let (address, tail) = text.split_at(end);
    // `feed::add` is a path in the code.
    let digit = address.bytes().any(|b| b.is_ascii_digit());
    (digit && address.parse::<Ipv6Addr>().is_ok()).then_some(tail)
}

/// `key=`, `key: ` and `"key":`; `Bearer <token>` has nothing in between.
fn names_secret(word: &str, tail: &str) -> bool {
    is_secret_name(word)
        && (word.eq_ignore_ascii_case("bearer")
            || tail
                .trim_start_matches([' ', '"', '\'', '\\'])
                .starts_with(['=', ':']))
}

/// The value is further on: `Some("<key>")`, `Bearer <token>` and SRT's
/// `#!::r=<key>`.
fn wraps_value(word: &str, tail: &str) -> bool {
    tail.starts_with(['(', '{', '[', '='])
        || word.eq_ignore_ascii_case("bearer")
        || word.eq_ignore_ascii_case("basic")
}

fn looks_secret(word: &str) -> bool {
    word.len() >= SECRET_LEN
        && !is_uuid(word)
        && word.bytes().any(|b| b.is_ascii_digit())
        && word.bytes().any(|b| b.is_ascii_alphabetic())
}

/// The id of a user, a node or a session.
fn is_uuid(word: &str) -> bool {
    word.len() == 36
        && word.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

#[cfg(test)]
mod tests;
