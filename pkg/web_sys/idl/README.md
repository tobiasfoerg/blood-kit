# Generated host API

Selected from @webref/idl 3.88.3 using webidl2 24.5.0.
This lists synchronous calls available in Window and dedicated Worker. All fail with `HostError`.
See [permissions and examples](../README.md), [notices](../THIRD_PARTY_NOTICES.md) and the [full inventory](../../../tools/webidl/coverage.md).

Grant the receiver or constructor and any returned interface. An extension on a baseline type also needs its baseline grant.
Only the listed argument counts are emitted. An omitted trailing argument is left to the native implementation.
Setters are not implied by attribute getters. The integer bridge limits `unsigned long` results to 2³¹−1.
Strings and JSON-encoded string sequences must fit the 1 MiB transfer limit.

## Default service

| Blood call | Services | WebIDL declaration | Source | Wasm import |
| --- | --- | --- | --- | --- |
| `HostURL.new(url: str) -> HostURL` | WebHost | `constructor(USVString url, optional USVString base)` | [URL](https://url.spec.whatwg.org/) | `web_url_new` |
| `HostURL.href(self_: HostURL) -> str` | WebHost | `attribute USVString href` | [URL](https://url.spec.whatwg.org/) | `web_url_href` |
| `HostURL.origin(self_: HostURL) -> str` | WebHost | `readonly attribute USVString origin` | [URL](https://url.spec.whatwg.org/) | `web_url_origin` |
| `HostURL.search_params(self_: HostURL) -> HostURLSearchParams` | WebHost | `readonly attribute URLSearchParams searchParams` | [URL](https://url.spec.whatwg.org/) | `web_url_search_params` |
| `HostURLSearchParams.get(self_: HostURLSearchParams, name: str) -> Option<str>` | WebHost | `USVString? get(USVString name)` | [URLSearchParams](https://url.spec.whatwg.org/) | `web_url_search_params_get` |
| `HostURLSearchParams.append(self_: HostURLSearchParams, name: str, value: str) -> ()` | WebHost | `undefined append(USVString name, USVString value)` | [URLSearchParams](https://url.spec.whatwg.org/) | `web_url_search_params_append` |
| `HostHeaders.new() -> HostHeaders` | WebHost | `constructor(optional HeadersInit init)` | [Headers](https://fetch.spec.whatwg.org/) | `web_headers_new` |
| `HostHeaders.get(self_: HostHeaders, name: str) -> Option<str>` | WebHost | `ByteString? get(ByteString name)` | [Headers](https://fetch.spec.whatwg.org/) | `web_headers_get` |
| `HostHeaders.append(self_: HostHeaders, name: str, value: str) -> ()` | WebHost | `undefined append(ByteString name, ByteString value)` | [Headers](https://fetch.spec.whatwg.org/) | `web_headers_append` |
| `HostHeaders.set(self_: HostHeaders, name: str, value: str) -> ()` | WebHost | `undefined set(ByteString name, ByteString value)` | [Headers](https://fetch.spec.whatwg.org/) | `web_headers_set` |
| `HostTextEncoder.new() -> HostTextEncoder` | WebHost | `constructor()` | [TextEncoder](https://encoding.spec.whatwg.org/) | `web_text_encoder_new` |
| `HostTextEncoder.encode(self_: HostTextEncoder, input: str) -> Vec<u8>` | WebHost | `Uint8Array encode(optional USVString input = "")` | [TextEncoder](https://encoding.spec.whatwg.org/) | `web_text_encoder_encode` |

## Opt-in extensions

| Blood call | Services | WebIDL declaration | Source | Wasm import |
| --- | --- | --- | --- | --- |
| `HostURL.with_base(url: str, base: str) -> HostURL` | WebHostExtras | `constructor(USVString url, optional USVString base)` | [URL](https://url.spec.whatwg.org/) | `web_ext_url_with_base` |
| `HostURL.protocol(self_: HostURL) -> str` | WebHost, WebHostExtras | `attribute USVString protocol` | [URL](https://url.spec.whatwg.org/) | `web_ext_url_protocol` |
| `HostURL.username(self_: HostURL) -> str` | WebHost, WebHostExtras | `attribute USVString username` | [URL](https://url.spec.whatwg.org/) | `web_ext_url_username` |
| `HostURL.password(self_: HostURL) -> str` | WebHost, WebHostExtras | `attribute USVString password` | [URL](https://url.spec.whatwg.org/) | `web_ext_url_password` |
| `HostURL.host(self_: HostURL) -> str` | WebHost, WebHostExtras | `attribute USVString host` | [URL](https://url.spec.whatwg.org/) | `web_ext_url_host` |
| `HostURL.hostname(self_: HostURL) -> str` | WebHost, WebHostExtras | `attribute USVString hostname` | [URL](https://url.spec.whatwg.org/) | `web_ext_url_hostname` |
| `HostURL.port(self_: HostURL) -> str` | WebHost, WebHostExtras | `attribute USVString port` | [URL](https://url.spec.whatwg.org/) | `web_ext_url_port` |
| `HostURL.pathname(self_: HostURL) -> str` | WebHost, WebHostExtras | `attribute USVString pathname` | [URL](https://url.spec.whatwg.org/) | `web_ext_url_pathname` |
| `HostURL.search(self_: HostURL) -> str` | WebHost, WebHostExtras | `attribute USVString search` | [URL](https://url.spec.whatwg.org/) | `web_ext_url_search` |
| `HostURL.hash(self_: HostURL) -> str` | WebHost, WebHostExtras | `attribute USVString hash` | [URL](https://url.spec.whatwg.org/) | `web_ext_url_hash` |
| `HostURL.to_json(self_: HostURL) -> str` | WebHost, WebHostExtras | `USVString toJSON()` | [URL](https://url.spec.whatwg.org/) | `web_ext_url_to_json` |
| `HostURLSearchParams.size(self_: HostURLSearchParams) -> u32` | WebHostExtras | `readonly attribute unsigned long size` | [URLSearchParams](https://url.spec.whatwg.org/) | `web_ext_url_search_params_size` |
| `HostURLSearchParams.delete(self_: HostURLSearchParams, name: str) -> ()` | WebHostExtras | `undefined delete(USVString name, optional USVString value)` | [URLSearchParams](https://url.spec.whatwg.org/) | `web_ext_url_search_params_delete` |
| `HostURLSearchParams.delete_value(self_: HostURLSearchParams, name: str, value: str) -> ()` | WebHostExtras | `undefined delete(USVString name, optional USVString value)` | [URLSearchParams](https://url.spec.whatwg.org/) | `web_ext_url_search_params_delete_value` |
| `HostURLSearchParams.has(self_: HostURLSearchParams, name: str) -> bool` | WebHostExtras | `boolean has(USVString name, optional USVString value)` | [URLSearchParams](https://url.spec.whatwg.org/) | `web_ext_url_search_params_has` |
| `HostURLSearchParams.has_value(self_: HostURLSearchParams, name: str, value: str) -> bool` | WebHostExtras | `boolean has(USVString name, optional USVString value)` | [URLSearchParams](https://url.spec.whatwg.org/) | `web_ext_url_search_params_has_value` |
| `HostURLSearchParams.get_all(self_: HostURLSearchParams, name: str) -> Vec<str>` | WebHost, WebHostExtras | `sequence<USVString> getAll(USVString name)` | [URLSearchParams](https://url.spec.whatwg.org/) | `web_ext_url_search_params_get_all` |
| `HostURLSearchParams.set(self_: HostURLSearchParams, name: str, value: str) -> ()` | WebHostExtras | `undefined set(USVString name, USVString value)` | [URLSearchParams](https://url.spec.whatwg.org/) | `web_ext_url_search_params_set` |
| `HostURLSearchParams.sort(self_: HostURLSearchParams) -> ()` | WebHostExtras | `undefined sort()` | [URLSearchParams](https://url.spec.whatwg.org/) | `web_ext_url_search_params_sort` |
| `HostHeaders.has(self_: HostHeaders, name: str) -> bool` | WebHostExtras | `boolean has(ByteString name)` | [Headers](https://fetch.spec.whatwg.org/) | `web_ext_headers_has` |
| `HostHeaders.delete(self_: HostHeaders, name: str) -> ()` | WebHostExtras | `undefined delete(ByteString name)` | [Headers](https://fetch.spec.whatwg.org/) | `web_ext_headers_delete` |
| `HostHeaders.get_set_cookie(self_: HostHeaders) -> Vec<str>` | WebHost, WebHostExtras | `sequence<ByteString> getSetCookie()` | [Headers](https://fetch.spec.whatwg.org/) | `web_ext_headers_get_set_cookie` |
| `HostTextEncoder.encoding(self_: HostTextEncoder) -> str` | WebHost, WebHostExtras | `readonly attribute DOMString encoding` | [TextEncoderCommon](https://encoding.spec.whatwg.org/) | `web_ext_text_encoder_encoding` |
| `HostTextEncoder.encode_empty(self_: HostTextEncoder) -> Vec<u8>` | WebHost, WebHostExtras | `Uint8Array encode(optional USVString input = "")` | [TextEncoder](https://encoding.spec.whatwg.org/) | `web_ext_text_encoder_encode_empty` |
| `HostTextDecoder.new() -> HostTextDecoder` | WebHostExtras | `constructor(optional DOMString label = "utf-8", optional TextDecoderOptions options = {})` | [TextDecoder](https://encoding.spec.whatwg.org/) | `web_ext_text_decoder_new` |
| `HostTextDecoder.with_label(label: str) -> HostTextDecoder` | WebHostExtras | `constructor(optional DOMString label = "utf-8", optional TextDecoderOptions options = {})` | [TextDecoder](https://encoding.spec.whatwg.org/) | `web_ext_text_decoder_with_label` |
| `HostTextDecoder.encoding(self_: HostTextDecoder) -> str` | WebHost, WebHostExtras | `readonly attribute DOMString encoding` | [TextDecoderCommon](https://encoding.spec.whatwg.org/) | `web_ext_text_decoder_encoding` |
| `HostTextDecoder.fatal(self_: HostTextDecoder) -> bool` | WebHostExtras | `readonly attribute boolean fatal` | [TextDecoderCommon](https://encoding.spec.whatwg.org/) | `web_ext_text_decoder_fatal` |
| `HostTextDecoder.ignore_bom(self_: HostTextDecoder) -> bool` | WebHostExtras | `readonly attribute boolean ignoreBOM` | [TextDecoderCommon](https://encoding.spec.whatwg.org/) | `web_ext_text_decoder_ignore_bom` |
| `HostEvent.new(name: str) -> HostEvent` | WebHostExtras | `constructor(DOMString type, optional EventInit eventInitDict = {})` | [Event](https://dom.spec.whatwg.org/) | `web_ext_event_new` |
| `HostEvent.type_(self_: HostEvent) -> str` | WebHost, WebHostExtras | `readonly attribute DOMString type` | [Event](https://dom.spec.whatwg.org/) | `web_ext_event_type_` |
| `HostEvent.cancelable(self_: HostEvent) -> bool` | WebHostExtras | `readonly attribute boolean cancelable` | [Event](https://dom.spec.whatwg.org/) | `web_ext_event_cancelable` |
| `HostEvent.prevent_default(self_: HostEvent) -> ()` | WebHostExtras | `undefined preventDefault()` | [Event](https://dom.spec.whatwg.org/) | `web_ext_event_prevent_default` |
| `HostEvent.default_prevented(self_: HostEvent) -> bool` | WebHostExtras | `readonly attribute boolean defaultPrevented` | [Event](https://dom.spec.whatwg.org/) | `web_ext_event_default_prevented` |
| `HostEvent.bubbles(self_: HostEvent) -> bool` | WebHostExtras | `readonly attribute boolean bubbles` | [Event](https://dom.spec.whatwg.org/) | `web_ext_event_bubbles` |
| `HostEvent.composed(self_: HostEvent) -> bool` | WebHostExtras | `readonly attribute boolean composed` | [Event](https://dom.spec.whatwg.org/) | `web_ext_event_composed` |
| `HostAbortController.new() -> HostAbortController` | WebHostExtras | `constructor()` | [AbortController](https://dom.spec.whatwg.org/) | `web_ext_abort_controller_new` |
| `HostAbortController.signal(self_: HostAbortController) -> HostAbortSignal` | WebHostExtras | `readonly attribute AbortSignal signal` | [AbortController](https://dom.spec.whatwg.org/) | `web_ext_abort_controller_signal` |
| `HostAbortController.abort(self_: HostAbortController) -> ()` | WebHostExtras | `undefined abort(optional any reason)` | [AbortController](https://dom.spec.whatwg.org/) | `web_ext_abort_controller_abort` |
| `HostAbortSignal.aborted(self_: HostAbortSignal) -> bool` | WebHostExtras | `readonly attribute boolean aborted` | [AbortSignal](https://dom.spec.whatwg.org/) | `web_ext_abort_signal_aborted` |
