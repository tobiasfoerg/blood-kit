use futures_util::stream;
use serde::Serialize;
use worker::*;

#[derive(Serialize)]
struct Message {
    ok: bool,
    message: &'static str,
    count: u32,
}

fn empty(status: u16) -> Result<Response> {
    Ok(Response::empty()?.with_status(status))
}

#[event(fetch)]
pub async fn fetch(req: Request, env: Env, _ctx: Context) -> Result<Response> {
    if req.method() != Method::Get {
        return empty(404);
    }
    let path = req.path();
    match path.as_str() {
        "/http" => {
            return Ok(Response::builder()
                .with_header("content-type", "text/plain")?
                .fixed(b"hello".to_vec()));
        }
        "/json" => {
            return Response::from_json(&Message {
                ok: true,
                message: "hello",
                count: 42,
            });
        }
        "/stream" => {
            let chunks = stream::iter((0..8).map(|_| Ok::<_, Error>(vec![b'x'; 16_384])));
            return Response::builder()
                .with_header("content-type", "application/octet-stream")?
                .from_stream(chunks);
        }
        _ => {}
    }

    let Some((route, key)) = path.strip_prefix('/').and_then(|p| p.split_once('/')) else {
        return empty(404);
    };
    if !matches!(route, "get" | "chain" | "use") || key.contains('/') {
        return empty(404);
    }
    let Ok(store) = env.kv("STORE") else {
        return empty(502);
    };
    // Keep the workers-rs control's native behavior, including values over 4 MiB.
    let key = if key == "fail" { "" } else { key };
    let mut body = match store.get(key).bytes().await {
        Ok(Some(bytes)) => bytes,
        Ok(None) => return empty(404),
        Err(_) => return empty(502),
    };
    if route == "chain" {
        let Ok(next) = std::str::from_utf8(&body) else {
            return empty(502);
        };
        body = match store.get(next).bytes().await {
            Ok(Some(bytes)) => bytes,
            Ok(None) => return empty(404),
            Err(_) => return empty(502),
        };
    } else if route == "use" {
        if let Some(first) = body.first_mut() {
            *first ^= 255;
        }
    }
    Response::from_bytes(body)
}
