pub mod feed;
pub mod parser;
use parser::FEED_LIMIT;
use serde_json::{Value as V, json};
type Result<T> = std::result::Result<T, &'static str>;
pub mod catalog;
pub mod engine;
pub mod inspect;
mod xhttp;
