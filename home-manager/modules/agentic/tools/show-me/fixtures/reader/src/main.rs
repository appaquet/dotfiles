use std::collections::HashMap;

/// Counts words in a text.
fn count(text: &str) -> HashMap<String, usize> {
    let mut map = HashMap::new();
    for word in text.split_whitespace() {
        *map.entry(word.to_lowercase()).or_insert(0) += 1;
    }
    map
}

fn main() {
    let counts = count("the quick brown fox jumps over the lazy dog");
    println!("{:?}", counts.get("the"));
}
