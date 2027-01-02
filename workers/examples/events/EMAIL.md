# Local inbound email

This example uses [Wrangler's simulated email endpoint](https://developers.cloudflare.com/email-service/observability/local-development/routing/).
Keep it local. It accepts only the synthetic envelope below and forwards only
to a fixed `.invalid` address. Do not configure a live route for this demo.

Install the workspace from the Bloods root with `pnpm install --frozen-lockfile`.
Build the events example from `workers/examples/events` with
`blood run worker_build -- events_demo.fetch --typed --strict`, then run
`node tests/email.mjs` from `workers/` for the synthetic stream and host
decision tests. Start the example from `workers/examples/events` with
`pnpm exec wrangler dev --local --ip 127.0.0.1 --port 18937 --inspector-port 18938`.
In another terminal:

```sh
for action in reject forward read; do
  printf 'From: display@example.invalid\r\nTo: demo@example.invalid\r\nMessage-ID: <%s@example.invalid>\r\nSubject: %s\r\n\r\nLocal test\r\n' "$action" "$action" |
    curl --data-binary @- 'http://127.0.0.1:18937/cdn-cgi/local/email?from=sender@example.invalid&to=test@example.invalid'
done
```

Look for `events email rejected`, `events email forwarded` and `events email read`
in Wrangler. Forwarding and stream reads use `fetch_resume` with
`worker.QueueEvent`, the result family for both Queue and Email operations;
`worker.QueueMetricsEvent` extends it with Queue metrics and outbound email
results.
The envelope addresses
deliberately differ from `From` and `To` in the MIME content.

`message.headers` is an immutable `web_sys.Headers`. Its `get` method
can combine repeated fields. The SDK accepts up to 512 header
entries and 64 KiB of UTF-8 envelope and header names and values combined.
An overflow fails the invocation. `raw_size` counts the complete MIME bytes.
The handler takes `move message: worker.EmailEvent` to transfer the single-use
`raw: web_sys.ReadableStream` to `.Stream(.Open(move raw), state)`. Read it
before other waits. Unclaimed streams are cancelled. The SDK checks the
[25 MiB inbound limit](https://developers.cloudflare.com/email-service/platform/limits/)
before handing over the stream. The example verifies the byte count at EOF.
No MIME bytes are copied into JSON. `can_be_forwarded` is optional for
runtimes without that property.

`ctx.set_reject(reason)` makes a permanent SMTP rejection. Use a public,
nonblank reason of at most 256 printable ASCII bytes. For forwarding, return
`.Email(ctx.forward_email(destination), state)` with one trusted, verified
ASCII mailbox (maximum 254 bytes). The SDK allows one successful decision per
invocation. A forward resumes with `.Email(.Forwarded)` or `.Email(.Error(reason))`.
Use `.Fail` for transient failures so delivery can retry. See Cloudflare's
[email handler API](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/).
