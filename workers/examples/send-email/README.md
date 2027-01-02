# Send one plain-text email

The [example](src/main.blood) submits a fixed notification through the
`NOTIFY` binding on POST. It returns 202 when Cloudflare accepts the request.
Acceptance does not confirm inbox delivery. [Inbound email and forwarding](../events/EMAIL.md)
use a separate event, capability and result.

## Run offline

Install the workspace from the Bloods root with `pnpm install --frozen-lockfile`.
Then build the example and run the offline test:

```sh
cd workers/examples/send-email
blood run worker_build -- send_email_demo.fetch --typed --strict
cd ../..
node --unhandled-rejections=strict tests/send-email.mjs
```

The test loads the compiled example and a disposable Worker in Node. Every
`send` is an in-memory test double. The example uses reserved `.invalid`
addresses and has no deployment or development script. Keep these placeholders;
the example has no authentication. No real delivery, account setup, suppression
handling or hosted quota behavior has been verified.

## Configure a binding

See [wrangler.jsonc](wrangler.jsonc) and Cloudflare's
[Send bindings](https://developers.cloudflare.com/email-service/configuration/send-bindings/).
Each `send_email` entry has a unique `name`. `destination_address` fixes one
recipient; `allowed_destination_addresses` lists permitted recipients.
Choose at most one. `allowed_sender_addresses` restricts the sender. Omit
restrictions only when the application should rely on Cloudflare’s account,
plan and domain policy. A sender needs an onboarded domain and a plan may
require verified recipients.

The SDK requires an explicit `to` even for a fixed destination. It compares
addresses exactly, including case, before calling the host. A declared Queue
with a `send` method cannot act as an email binding. Named environments must
declare their own bindings. Use the same `--config` and `--env` for `types`
and the build. Address policy is compiled into the adapter; keep generated
artifacts private and rebuild whenever the policy changes.

## Message and continuation limits

This SDK uses the [structured Workers API](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/).
Cloudflare supports [larger messages and more recipients](https://developers.cloudflare.com/email-service/platform/limits/).
The SDK accepts only the following fields:

| Field        | SDK limit                                                                                                                                                                                                                    |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `from`, `to` | One ASCII mailbox each, up to 254 bytes. The local part is 1–64 letters, digits or `._%+-`, with no edge or consecutive dots. The domain needs at least two labels of 1–63 letters, digits or hyphens, with no edge hyphens. |
| `subject`    | 1–256 UTF-8 bytes, no ASCII controls or DEL.                                                                                                                                                                                 |
| `text`       | 1–65,536 UTF-8 bytes. LF and CRLF are allowed. NUL and bare CR are rejected.                                                                                                                                                 |

Raw MIME, HTML, attachments, custom headers, display names and recipient
lists are outside this API. Return `Step.SendEmail` with at most 64 KiB of
owned JSON state. The example carries only a ticket number. The runtime
reserves one attempt **before** calling `send`, across all bindings in that
invocation. A later resume cannot repeat the call, even if the first promise
rejected. Local validation and policy failures make no attempt. A separate
invocation, including an event redelivery, has a fresh budget. Applications
that need deduplication across requests must track their own operation IDs.

## Results

`worker.SendEmailResult` is `.Accepted` for a successful receipt with a
nonempty `messageId`, or `.Error(worker.SendEmailError)`. Only the category
crosses back to Blood. The adapter does not log the message, addresses,
receipt, exception text or arbitrary provider codes.

| Error                             | Meaning                                                                                                         |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `Invalid`, `LimitExceeded`        | Invalid framing or fields, SDK size/operation limit, or a provider validation, size or quota error.             |
| `MissingBinding`, `WrongBinding`  | Binding absent, undeclared, from another family or missing a callable `send`.                                   |
| `RecipientDenied`, `SenderDenied` | Local address policy or provider restriction, including plan and suppression decisions.                         |
| `Configuration`, `Unavailable`    | Sender domain unavailable or unconfigured; binding access failed or the service is unavailable.                 |
| `Scope`, `AlreadySent`            | Stale handle or an earlier host send attempt in this invocation.                                                |
| `DeliveryFailed`                  | Delivery rejection, unknown exception or malformed receipt. The outcome can be uncertain; do not retry blindly. |
