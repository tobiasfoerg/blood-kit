# Portable streams

`web_sys` provides synchronous, bounded `WritableStream`, `TransformStream`,
`ReadableStream.pipe_to` and portable `pipeThrough` (`pipe_through_transform`)
for local byte streams. They live in `src/stream_writable.blood` and are tested
by `src/stream_writable_tests.blood`. Portable pipes reject live or callback
sources with `StreamError.Unsupported`. An embedding still owns flow control
for invocation-bound transfers.

## Bounded WritableStream

`WritableStream.new(capacity = 65536)` allocates a bounded FIFO sink queue. The
default high-water mark is 64 KiB. The stream is a linear handle; `release()`
drops its state and buffers.

```blood
let sink = web_sys.WritableStream.new(8)
defer sink.release()
let writer = sink.get_writer()?
defer writer.release_lock()
assert writer.ready()
writer.write(std.bytes.of_str("abcd"))?
assert sink.take_chunk() == .Some(std.bytes.of_str("abcd"))
writer.close()?
```

- A stream has at most one writer. `get_writer()` fails with
  `StreamError.Locked` while another writer owns the lock. `stream.locked()`
  reports it.
- `writer.ready()` is true only while the stream is open and a byte fits in
  both the byte budget and chunk-slot budget. `desired_size()` reports the
  remaining byte budget (zero when full or terminal); `capacity()` reports the
  configured byte bound. Locks carry acquisition tokens, so releasing a stale
  closed/aborted writer handle cannot unlock a later writer.
- `writer.write(chunk)` fails with `.WouldBlock`, `.Closed`, `.Aborted`,
  `.Errored` or `.Released`. `writer.try_write(chunk)` returns
  `StreamWriteError` and returns the owned chunk unchanged on `WouldBlock`,
  `Closed`, `Aborted` and `Released`, so a slow sink never drops pending data.
  A transform failure after accepting input is `StreamWriteError.Failed`.
- Writes queue in order up to `capacity` bytes. `stream.take_chunk()` is the
  sink side: it removes the oldest chunk. `stream.drain(limit)` removes up to
  `limit` chunks. `buffered_bytes()`, `buffered_chunks()` and `capacity()`
  expose queue state.
- `writer.close()` or `stream.close()` stops writes and lets queued chunks
  drain first. The stream becomes `is_closed()` after its last queued chunk is
  taken. `writer.close()` on an active writer marks the lock free; call
  `writer.release_lock()` to consume the writer handle. `stream.close()` fails
  with `.Locked` while a writer exists.
- `writer.abort(reason)` or `stream.abort(reason)` discards queued chunks
  immediately, records `error_reason()`, and releases the writer lock and queue
  buffers. The writer handle is still consumed with `release_lock()`. Aborting
  an already closed or aborted stream is idempotent: normal `Closed` stays
  closed with no error reason, and the first abort reason is preserved. A later
  writer sees the terminal state and `write`/`try_write` preserve the failed
  reason and chunk.
- `WritableStream.release()` drops the boxed state.

Queue storage is fixed at construction: at most `capacity` payload bytes plus
bounded varint chunk metadata (`capacity / 128` extra bytes for multi-byte
lengths), or about `2 * capacity`: queued chunks and metadata never grow under
a stalled sink, including mixed empty chunks and larger payloads. Closing with
an empty queue, aborting and failing replace buffers with empty vectors so
storage is released immediately; a normal close holds chunks until the sink
drains them. `release()` drops the state box.

## Bounded TransformStream

`TransformStream.new(algorithm, input_capacity = 65536, output_capacity = 65536)`
takes a stored transform function:

```blood
fn algorithm(mut state: Vec<u8>, input: [u8], done: bool) -> web_sys.TransformReply
```

`state` is retained between calls. `done=true` is one final flush call with an
empty input; the function returns `TransformReply.chunk(bytes)` for output,
`TransformReply.empty()` to skip output, or `TransformReply.failed(reason)`.
`TransformStream.identity` echoes chunks and `TransformStream.failing` always
fails.

```blood
let transform = web_sys.TransformStream.new(web_sys.TransformStream.identity, 4, 4)
defer transform.release()
let writer = transform.get_writer()?
defer writer.release_lock()
let reader = transform.get_reader()?
defer reader.release_lock()
writer.write(std.bytes.of_str("ab"))?
assert reader.read() == .Ok(.Chunk(std.bytes.of_str("ab")))
writer.close()?
assert reader.read() is .Ok(.End)
```

- Writable and readable sides have independent locks. `get_writer()` and
  `get_reader()` fail with `.Locked` while held; `writable_locked()` and
  `readable_locked()` report them. `writer.ready()` and `desired_size()`
  describe input room; `transform.buffered_input_bytes()`,
  `buffered_output_bytes()`, `desired_input_size()` and
  `desired_output_size()` report both stages.
- A write either queues in the bounded input queue or returns the chunk on
  `WouldBlock`. The transform runs while processing a chunk only when no output
  chunk is pending. It stores at most one pending output chunk (bounded by
  `output_capacity`); while it is pending, additional writes wait in the input
  queue and backpressure propagates. Input chunks larger than the input budget
  are rejected with `WouldBlock` and returned unchanged.
- Transform reply length is checked before any output copy: replies larger
  than `output_capacity` fail immediately without allocating a duplicate, and
  failed replies skip output compaction entirely. Successful replies are copied
  into compact owned output chunks (excess backing capacity is dropped); the
  final flush also frees the retained transform state backing buffer. A reply
  larger than `output_capacity` fails the stream with reason
  `Transform output exceeded output capacity`. A transform error fails it with
  the supplied reason. Failure clears both queues and retained state, releases
  both tokens/locks, and makes `writer`/`reader` report `Errored`/`Failed` with
  `error_reason()`. Terminal transitions are idempotent and preserve the first
  reason; a terminal writer abort or reader cancel only releases its own lock
  and keeps the other side's reacquired lock. Failed streams still enforce
  reacquired writer/reader locks; stale handles cannot clear a newer lock.
  `desired_output_size()` is zero for every non-open phase.
  `reader.read()` returns `ReadStep.Chunk`, `ReadStep.Pending` (open, no output
  ready), `ReadStep.End`, or a `StreamReadError` (including `TooLarge` for an
  unfit text scalar).
- Closing input drains queued input and flushes the transform once output has
  room. If a final flush reply fails after `writer.close()` accepted the close,
  the error appears on `reader.read()` and `error_reason()`; the writer lock is
  already free. `reader.read()` returning `End` frees input/output buffers and
  marks the readable side done; `reader.cancel(reason)` and `writer.abort(reason)`
  clear both sides and propagate the reason in both directions. Both cancel and
  abort borrow their handle; consume it with `release_lock()` and release the
  stream with `release()`.
- The retained `state` bytes belong to the transform function. The stream
  bounds queued input and one output chunk, not memory the caller's algorithm
  retains internally.

## Pipes and cancellation

`ReadableStream.from_bytes(bytes)` and `ReadableStream.from_text(text)` create
local sources for portable pipes. Text sources decode streaming UTF-8 with one
initial BOM stripped, never split a UTF-8 scalar across chunks, and yield
UTF-8 bytes. Chunk limits are decoded output room: a small sink or transform
receives only as many UTF-8 bytes as fit, and the source cursor stays at the
unconsumed scalar when the next scalar does not fit yet. If a scalar is larger
than the destination's configured capacity, `pipe_to` returns `.Err(.Overflow)`
(or `PipedReadable` reports `StreamReadError.TooLarge` / `.Err(.Overflow)`)
without consuming the source. Cached text length is decremented on portable
consumption and reset when a reader cancels or discards a source.

`source.pipe_to(writer, chunk_size = 65536)` is a synchronous resumable pump
into a `WritableStreamDefaultWriter`. It reads only as much source data as the
sink's current `desired_size()` allows:

```blood
let source = web_sys.ReadableStream.from_bytes(payload)
let sink = web_sys.WritableStream.new(4)
defer sink.release()
let writer = sink.get_writer()?
defer writer.release_lock()
loop {
    match source.pipe_to(writer, 4)? {
        .Done => break,
        .Blocked => while sink.take_chunk() is .Some(chunk) { /* consume */ },
    }
}
writer.close()?
```

- No source byte is consumed when the sink is blocked; `Blocked` means drain
  the sink and call again. `Done` means the source ended. The caller closes the
  writer and releases its lock after `Done` (the synchronous pump borrows the
  writer so it can resume after `Blocked`; it does not automatically close the
  destination).
- Source locking is checked before destination terminal state, so a locked
  source is never discarded or mutated by a terminal destination. If the
  destination is already closing, closed or aborted, `pipe_to` discards the
  remaining unlocked local source, marks it cancelled, resets cached text
  length, and returns `.Err(.Closed)` or `.Err(.Aborted)`; both pumps treat a
  closing sink as closed. If the source was cancelled, `pipe_to` aborts the
  destination with reason `"Source cancelled"` and returns `.Err(.Aborted)`.
  Destination terminal errors also discard the local source. These cover
  cancellation in both directions. `ReadableStreamTextReader.cancel()` marks
  the local source cancelled and finishes its cached text length.
- `source.pipe_through_transform(transform)` consumes a local source and a
  `TransformStream` and returns a linear `PipedReadable`. It fails with
  `.Unsupported` for live/callback sources, `.Locked` while the source has a
  reader or the transform has a held side, `.Closed` for a transform whose
  input is already closed, and `.Aborted`/`.Errored` for a terminal transform;
  on failure it releases the transform. `PipedReadable.read()` pulls
  source bytes only when the transform has input room and emits output only as
  requested; `PipedReadable.pipe_to(writer, chunk_size)` is the resumable sink
  pump with the same `Done`/`Blocked` contract. `PipedReadable.cancel(reason)`
  cancels the upstream transform/source; `PipedReadable.release()` drops it.
- `PipedReadable.pipe_to` checks known upstream terminal state (failed or
  aborted transform, cancelled source, or finished readable output) before
  checking sink readiness, without pulling new input. Backpressure from a full
  sink therefore cannot hide cancellation or failure. If a transform fails,
  the destination writer is aborted with the transform reason and the call
  returns `.Err(.Errored)`. A cancelled upstream source aborts the destination
  with `"Source cancelled"` and returns `.Err(.Aborted)`. If the destination is
  aborted, the piped transform is aborted with reason `"Destination failed"`
  and subsequent `PipedReadable.read()` reports
  `Aborted("Destination failed")`. The piped source, input queue and pending
  output are bounded by the transform capacities; `read`/`pipe_to` stop pulling
  as soon as one output chunk is pending or the sink is full.

Every terminal path clears buffered bytes and releases locks: close after
drain, abort, transform failure or overflow, reader cancel, piped cancel and
release all leave `buffered_*_bytes() == 0`, `buffered_chunks() == 0` where
applicable and lock predicates false, and do not allocate. A linear handle
still has to be consumed with `release_lock()`/`release()` (or `PipedReadable`'s
`cancel`/`release`).

## Compatibility and limits

- These APIs are synchronous state machines, not JavaScript promises or async
  iterators. `read()`/`pipe_to()` report `Pending`/`Blocked` instead of waking
  a future; callers resume when demand appears.
- Byte chunks are owned `Vec<u8>`. Chunk identity is preserved on `take_chunk`,
  transform input/output and singular reads; `pipe_to` may split a source chunk
  to fit the sink's current room. Text sources yield decoded UTF-8 bytes.
- Portable pipes accept only local buffered sources. Live request, response
  and callback streams continue through `ReadableStream.pipe_through(state)`
  and the embedding's existing transfers.
- There is no BYOB reader for portable writable/transform queues, no generic
  `TransformStream` property getter/observer API, and no cross-invocation
  transfer for these linear handles. Transform output larger than
  `output_capacity` is an explicit terminal overflow rather than unbounded
  buffering.

Run the portable stream tests with the package checks from the repository
root:

```sh
blood test pkg/web/web_sys --engine native -k "portable"
blood test pkg/web/web_sys --engine native
blood test pkg/web/web_sys --engine native --release
```
