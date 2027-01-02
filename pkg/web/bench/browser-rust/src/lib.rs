use wasm_bindgen::prelude::*;
use web_sys::{Headers, TextEncoder, Url};

// Keep in sync with pkg/web/web_sys/bench/browser.blood.in and direct().
#[wasm_bindgen]
pub fn web_bench(which: i32, variant: i32) -> i32 {
    let second = variant == 1;
    let ok = match which {
        0 => true,
        1 => {
            let url = Url::new(if second {
                "https://EXAMPLE.org:443/b"
            } else {
                "https://EXAMPLE.org:443/a"
            })
            .unwrap();
            let origin = url.origin();
            let href = url.href();
            origin == "https://example.org"
                && href
                    == if second {
                        "https://example.org/b"
                    } else {
                        "https://example.org/a"
                    }
        }
        2 => {
            let url = Url::new("https://example.org/?tag=one").unwrap();
            let params = url.search_params();
            let tag = params.get("tag");
            params.append("name", if second { "c d" } else { "a b" });
            let href = url.href();
            tag.as_deref() == Some("one")
                && href
                    == if second {
                        "https://example.org/?tag=one&name=c+d"
                    } else {
                        "https://example.org/?tag=one&name=a+b"
                    }
        }
        3 => {
            let headers = Headers::new().unwrap();
            headers.set("X-Example", "  first  ").unwrap();
            headers
                .append("x-example", if second { "third" } else { "second" })
                .unwrap();
            let value = headers.get("X-EXAMPLE").unwrap();
            value.as_deref()
                == Some(if second {
                    "first, third"
                } else {
                    "first, second"
                })
        }
        4 => {
            let encoder = TextEncoder::new().unwrap();
            let bytes = encoder.encode_with_input(if second { "b😀" } else { "a😀" });
            bytes
                == if second {
                    b"b\xf0\x9f\x98\x80"
                } else {
                    b"a\xf0\x9f\x98\x80"
                }
        }
        _ => false,
    };
    if ok { variant + 1 } else { 0 }
}
