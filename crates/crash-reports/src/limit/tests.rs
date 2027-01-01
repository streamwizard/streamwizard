use super::*;

fn error(message: &str) -> Event<'static> {
    Event {
        message: Some(message.to_owned()),
        ..Default::default()
    }
}

#[test]
fn lets_the_same_error_through_twenty_times_a_day() {
    let start = Instant::now();
    let mut limiter = Limiter::new(start);
    let sent = (0..100)
        .filter(|n| limiter.allow(&error(&format!("feed {n} of user a{n}f closed")), start))
        .count();
    assert_eq!(sent, 20);
    assert!(limiter.allow(&error("something else"), start));
    assert!(limiter.allow(&error("feed 1 of user a1f closed"), start + WINDOW));
}

#[test]
fn lets_two_hundred_errors_through_a_day() {
    let start = Instant::now();
    let mut limiter = Limiter::new(start);
    let sent = (0..1000u32)
        .filter(|n| {
            let word: String = n.to_string().bytes().map(|b| (b + 49) as char).collect();
            limiter.allow(&error(&word), start)
        })
        .count();
    assert_eq!(sent, 200);
}
