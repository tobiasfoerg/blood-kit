# Fetch router

`router` dispatches a `web_sys.Request` to a synchronous Blood handler and
returns a `web_sys.Response`. It depends only on `web_sys`. Add
`Dep { name: "router", caps: [] }` and `Dep { name: "web_sys", caps: [] }`
to your application's `package.blood`.

For a separate project, pin both dependencies to the same Bloods Git
revision. Set `source: .Git { url: "https://github.com/tobiasfoerg/bloods.git",
rev: "FULL_COMMIT_SHA", path: "pkg/web/router" }` for `router` and use
`path: "pkg/web/web_sys"` for `web_sys`. Replace the placeholder with a full
commit ID. Run `blood pkg lock` and keep `package.lock` under version control.

Copy [the example](examples/greeting_tests.blood.in) into your application's
`src/greeting_tests.blood`, adjusting its namespace to your package name.
Run `blood test --engine native --frozen`. The example dispatches in memory
and requires no network, server or platform bindings.

```blood
namespace router_check

priv fn greet(move ctx: router.Context<str>) -> web_sys.Response {
    let name = ctx.param_or("name", "world")
    web_sys.Response.new(.Text("${ctx.state}, $name!")) ?? web_sys.Response.error()
}

test "route a greeting" {
    let routes: router.Router<str> = router.Router.new()
    routes.get("/hello/:name", greet)
    let request = web_sys.Request.new("https://example.org/hello/Ada")?
    let response = routes.fetch(move request, "Hello")
    assert response.status == 200
    assert response.text()? == "Hello, Ada!"
}
```

## Matching

Register routes with `get`, `head`, `post`, `put`, `patch`, `delete`,
`options`, `any`, or `route("PURGE", path, handler)`. Fetch uppercases DELETE,
GET, HEAD, OPTIONS, POST and PUT. Other method names are case-sensitive.
The router compares host constraints first, then path segments from left to right:

1. A literal like `/users/new` beats `/users/:id`.
2. `:id` captures one nonempty segment and beats `*path`.
3. A final `*path` captures the remaining path. `/files/*path` matches
   `/files/` with an empty capture and requires the slash after `files`.
   Use `*` to ignore the capture.

Ties keep registration order. For HEAD, an equally specific HEAD or ANY
route wins over a GET fallback. The router removes the body after middleware.
An unmatched pathname returns 404. A matching path with no eligible method
returns 405 with an `Allow` header, including HEAD when GET is registered.

Path matching is case-sensitive and preserves trailing slashes. Segments are
split before percent decoding, so `a%2Fb` captures `a/b` in one parameter.
`+` stays literal. Read query values with `ctx.url.params.get("q")`.

### Optional groups

Parentheses make part of the path optional. A route registered as
`/docs(/v:version(/:slug))` matches all three paths below:

| Request path | `ctx.param("version")` | `ctx.param("slug")` |
| --- | --- | --- |
| `/docs` | `.None` | `.None` |
| `/docs/v2` | `.Some("2")` | `.None` |
| `/docs/v2/start` | `.Some("2")` | `.Some("start")` |

A segment can contain one parameter with a literal prefix or dot suffix.
For `/blog/:slug(.html)`, both `/blog/hello` and `/blog/hello.html` capture
`hello`. The most specific matching branch determines the captures. Use
`%28` and `%29` for literal parentheses.

Registration expands up to 64 path variants per route. Empty groups,
unbalanced parentheses and patterns exceeding this limit never match.
Each registration counts once in `routes.len()`.

### Hosts and query strings

`https://:tenant.example.test/docs/:slug?preview` requires HTTPS, one tenant
label and a `preview` query key. Both `tenant` and `slug` are available to
middleware and the handler. Use `//api.example.test/docs` to leave the
scheme open, or `/docs` to leave the host open too.

Host labels match ASCII case-insensitively. A leading `*sub` captures one
or more labels: `//*sub.example.test/` captures `a.b` for `a.b.example.test`.
Use ASCII Punycode for internationalized labels and brackets for IPv6.
Host patterns without a port require the default port. Specify a port to
match it explicitly, as in `//localhost:8080/`. If a path and host use
the same parameter name, the host capture wins.

`?q` requires the key, `?q=` requires an empty value, and `?q=a+b` requires
the value `a b`. Combine requirements with `&`. Any occurrence of a repeated
key can satisfy a requirement. Extra keys are allowed. For otherwise equal
routes, more constraints win, then more exact values. A host or query
mismatch excludes the route from the `Allow` header.

## Middleware and state

`Router<C>` passes the state supplied to `fetch` into `Context<C>`. Use
`Router<()>` and `()` when no state is needed. Stored handlers and middleware
must be noncapturing functions that handle their own failures.

Register middleware with `routes.use(require_client)` before dispatch.
Middleware runs in registration order after route selection, including on
404 and 405. It can inspect `ctx.param("name")`, change state, return early,
or call `next.call(move ctx)` and modify the returned response.

```blood
priv fn require_client(move ctx: router.Context<str>, move next: router.Next<str>) -> web_sys.Response {
    if ctx.header("x-client").is_none() {
        return web_sys.Response.new(.Text("Missing x-client"), web_sys.ResponseInit { status: 400 }) ?? web_sys.Response.error()
    }
    next.call(move ctx)
}
```
