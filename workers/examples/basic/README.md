# Basic Worker

Follow the [local setup](../../README.md#run-locally), then edit
[`src/main.blood`](src/main.blood). This handler returns a response directly
and needs no bindings. It also serves as the [proxy's origin](../proxy/README.md).

- `/`, `/html` and `/json` return the same greeting in three formats.
- `/ids` shows the exact JSON spelling of large integers and `1.0`. Inspect
  the raw response with `curl` before a JavaScript client parses the numbers.
- `/bytes` returns five binary bytes, `/empty` returns 204 and `/redirect`
  redirects to `/`.
