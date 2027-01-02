import module from "./worker.wasm"
// @web_host
import { createHost } from "./web_sys/index.mjs"
// @end
// @rpc_server
import { WorkerEntrypoint, RpcTarget } from "cloudflare:workers"
// @end
// @durable
import { DurableObject } from "cloudflare:workers"
// @end
// @workflow_class
import { WorkflowEntrypoint } from "cloudflare:workers"
import { NonRetryableError } from "cloudflare:workflows"
// @end

const encoder = new TextEncoder()
const decoder = new TextDecoder()
// A binding name is opaque; a leading U+FEFF is part of the name.
const exactDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
const levels = ["log", "debug", "info", "warn", "error"]
const tracing = TRACING_ENABLED
const outputChunkSize = 64 * 1024
// Share only the extra space for large relay reads across the isolate.
// A stalled download cannot prevent another stream from making progress.
const initialRead = 4 * 1024
const maxRelayRead = 256 * 1024
let relayAvailable = 8 * 1024 * 1024
const invocations = new Map()
// @rpc
function rpcShape(type, value) {
  switch (type) {
    case "str":
      return (
        typeof value === "string" &&
        value.length <= 65536 &&
        encoder.encode(JSON.stringify(value)).length <= 65536
      )
    case "i32":
      return Number.isInteger(value) && value >= -2147483648 && value <= 2147483647
    case "bool":
      return typeof value === "boolean"
    default:
      return false
  }
}
// @end
let nextInvocation = 1n

// enterSpan calls back synchronously and returns the callback's promise. Keep
// that promise authoritative even if instrumentation throws after entry.
function instrument(ctx, name, call) {
  if (!tracing) return call()
  let result
  const run = () => (result ??= call()) // All callers return promises.
  try {
    const wrapped = ctx.tracing?.enterSpan?.(name, run)
    if (wrapped && wrapped !== result) Promise.resolve(wrapped).catch(() => {})
  } catch {
    /* Missing or faulty platform instrumentation. */
  }
  return run()
}

function endSpan(span, failed) {
  if (!span) return
  if (failed) {
    try {
      span.setStatus({ code: "error" })
    } catch {}
  }
  try {
    span.end()
  } catch {}
}

// A response stream may finish after the handler returns. Closing it and
// handling an error during construction can reach the same terminal path.
function streamSpan(ctx) {
  if (!tracing) return
  try {
    let span = ctx.tracing?.startSpan?.("blood.stream")
    if (span)
      return {
        end(status) {
          const current = span
          span = undefined
          try {
            current?.setAttribute("blood.outcome", status)
          } catch {}
          endSpan(current, status === "error")
        },
      }
  } catch {}
}

// A Wasm trap can interrupt allocator/stack bookkeeping. Keep every pending
// callback tied to its original instance; only new requests may start afresh.
function createRuntime() {
  let retired = false
  // @web_host
  const webHost = createHost({
    memory: () => wasm.memory,
    capabilities: ["URL", "URLSearchParams", "Headers", "TextEncoder"],
  })
  // @end
  const wasm = new WebAssembly.Instance(module, {
    env: {
      // @web_host
      ...webHost.imports,
      // @end
      /* METHODS */
      // @durable
      blood_object_id(id, ptr, length, kind, value, size, out, capacity) {
        const scope = invocations.get(id)
        if (!scope?.env || capacity !== 64 || size > 2048) return -3
        try {
          const memory = wasm.memory.buffer
          const binding = exactDecoder.decode(new Uint8Array(memory, ptr >>> 0, length))
          const ns = fetchBinding(scope.env, { family: "durable", binding })
          if (!ns) return -1
          const input = exactDecoder.decode(new Uint8Array(memory, value >>> 0, size))
          let objectId
          switch (kind) {
            case 0:
              objectId = ns.idFromName(input)
              break
            case 1:
              objectId = ns.newUniqueId()
              break
            case 2:
              objectId = ns.idFromString(input)
              break
            default:
              return -3
          }
          const text = objectId.toString()
          if (!/^[\da-f]{64}$/.test(text)) return -3
          new Uint8Array(memory, out >>> 0, capacity).set(encoder.encode(text))
          return 64
        } catch {
          return kind === 2 ? -2 : -3
        }
      },
      blood_object_storage(id, requestPtr, requestLength, outPtr, outCapacity) {
        const scope = invocations.get(id)
        if (!scope?.objectTurn || !scope.ctx?.storage) return -1
        const capacity = outCapacity >>> 0
        if (requestLength > 4194304) return -3
        let requestText
        try {
          requestText = exactDecoder.decode(
            new Uint8Array(wasm.memory.buffer, requestPtr >>> 0, requestLength >>> 0),
          )
        } catch {
          return -2
        }
        const responseLimit = 4194304
        const failReply = (name, message) => ({
          ok: false,
          error_name: name,
          error_message: message ?? "",
        })
        const invalid = () => {
          const error = new Error("Invalid object storage request")
          error.name = "ObjectStorageInvalid"
          return error
        }
        const unavailable = () => {
          const error = new Error("Object storage unavailable")
          error.name = "ObjectStorageUnavailable"
          return error
        }
        const limited = () => {
          const error = new Error("Object storage limit exceeded")
          error.name = "ObjectStorageLimitExceeded"
          return error
        }
        const unsafe = {}
        // Local, upper-bound accounting for JSON bytes. It runs before rows or
        // blobs are materialized so a large result cannot exhaust JS memory.
        const newBudget = (remaining) => ({
          bytes: 0,
          rows: 0,
          limit: remaining ?? responseLimit - 65536,
        })
        const charge = (budget, bytes) => {
          if (bytes < 0 || budget.bytes + bytes > budget.limit) throw limited()
          budget.bytes += bytes
        }
        const jsonStringBytes = (value) => {
          let bytes = 2
          for (let i = 0; i < value.length; i++) {
            const code = value.charCodeAt(i)
            if (code === 34 || code === 92) bytes += 2
            else if (code < 32) bytes += 6
            else if (code < 128) bytes += 1
            else if (code < 2048) bytes += 2
            else if (code >= 0xd800 && code <= 0xdbff) {
              const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0
              if (next >= 0xdc00 && next <= 0xdfff) {
                bytes += 4
                i++
              } else {
                bytes += 6
              }
            } else if (code >= 0xdc00 && code <= 0xdfff) {
              bytes += 6
            } else {
              bytes += 3
            }
          }
          return bytes
        }
        const encodeValue = (value, budget) => {
          if (value === null || value === undefined) {
            charge(budget, 4)
            return null
          }
          if (typeof value === "boolean") {
            charge(budget, 5)
            return value
          }
          if (typeof value === "string") {
            charge(budget, jsonStringBytes(value))
            return value
          }
          if (typeof value === "number") {
            if (
              !Number.isFinite(value) ||
              (Number.isInteger(value) && !Number.isSafeInteger(value))
            )
              throw unsafe
            charge(budget, 32)
            return value
          }
          if (typeof value === "bigint") {
            if (value < -9007199254740991n || value > 9007199254740991n) throw unsafe
            charge(budget, 32)
            return Number(value)
          }
          if (value instanceof ArrayBuffer) {
            const length = value.byteLength
            charge(budget, length * 4 + 2)
            return Array.from(new Uint8Array(value))
          }
          if (ArrayBuffer.isView(value)) {
            const length = value.byteLength
            charge(budget, length * 4 + 2)
            return Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
          }
          if (Array.isArray(value)) {
            charge(budget, 2 + value.length)
            return value.map((item) => encodeValue(item, budget))
          }
          if (typeof value === "object") {
            const keys = Object.keys(value)
            charge(budget, 2 + keys.length)
            const out = Object.create(null)
            for (const key of keys) {
              charge(budget, jsonStringBytes(key) + 2)
              out[key] = encodeValue(value[key], budget)
            }
            return out
          }
          throw unsafe
        }
        const decodeValue = (value) => {
          if (value === null) return null
          if (typeof value === "boolean" || typeof value === "string") return value
          if (typeof value === "number") {
            if (!Number.isFinite(value)) throw invalid()
            return value
          }
          if (Array.isArray(value)) {
            for (const item of value) {
              if (!Number.isInteger(item) || item < 0 || item > 255) throw invalid()
            }
            return Uint8Array.from(value)
          }
          throw invalid()
        }
        const sqlStore = (storage) => {
          const sql = storage.sql
          if (!sql || typeof sql.exec !== "function") throw unavailable()
          return sql
        }
        const kvStore = (storage) => {
          const kv = storage.kv
          if (
            !kv ||
            typeof kv.get !== "function" ||
            typeof kv.put !== "function" ||
            typeof kv.delete !== "function" ||
            typeof kv.list !== "function"
          )
            throw unavailable()
          return kv
        }
        const count = (value) => {
          if (value === undefined || value === null) return 0
          if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw unsafe
          return value
        }
        const runSql = (storage, op, budget) => {
          const sql = sqlStore(storage)
          if (typeof op.sql !== "string") throw invalid()
          const params = Array.isArray(op.params) ? op.params.map(decodeValue) : []
          const cursor = sql.exec(op.sql, ...params)
          const columns =
            cursor && Array.isArray(cursor.columnNames) ? cursor.columnNames.map(String) : []
          charge(budget, 160)
          charge(budget, 2 + columns.length)
          for (const name of columns) charge(budget, jsonStringBytes(name) + 1)
          const rows = []
          if (cursor && typeof cursor.raw === "function") {
            const raw = cursor.raw()
            for (;;) {
              const step = raw.next()
              if (step.done) break
              budget.rows += 1
              if (budget.rows > 10000) throw limited()
              const cells = step.value
              const row = Object.create(null)
              charge(budget, 2 + columns.length)
              for (let i = 0; i < columns.length; i++) {
                charge(budget, jsonStringBytes(columns[i]) + 2)
                row[columns[i]] = encodeValue(cells[i], budget)
              }
              rows.push(row)
            }
          } else if (cursor && typeof cursor.toArray === "function") {
            for (const item of cursor.toArray()) {
              budget.rows += 1
              if (budget.rows > 10000) throw limited()
              const keys = item && typeof item === "object" ? Object.keys(item) : []
              const row = Object.create(null)
              charge(budget, 2 + keys.length)
              for (const key of keys) {
                charge(budget, jsonStringBytes(key) + 2)
                row[key] = encodeValue(item[key], budget)
              }
              rows.push(row)
            }
          }
          const rowsRead =
            cursor && typeof cursor.rowsRead === "function" ? cursor.rowsRead() : cursor?.rowsRead
          const rowsWritten =
            cursor && typeof cursor.rowsWritten === "function"
              ? cursor.rowsWritten()
              : cursor?.rowsWritten
          return { rows, columns, rows_read: count(rowsRead), rows_written: count(rowsWritten) }
        }
        const runKvList = (storage, request, budget) => {
          const kv = kvStore(storage)
          const raw = request.options && typeof request.options === "object" ? request.options : {}
          const options = {}
          if (typeof raw.prefix === "string") options.prefix = raw.prefix
          if (typeof raw.start === "string") options.start = raw.start
          if (typeof raw.startAfter === "string") options.startAfter = raw.startAfter
          if (typeof raw.end === "string") options.end = raw.end
          if (typeof raw.reverse === "boolean") options.reverse = raw.reverse
          if (typeof raw.limit === "number" && Number.isSafeInteger(raw.limit))
            options.limit = raw.limit
          if (options.start !== undefined && options.startAfter !== undefined) throw invalid()
          const list = kv.list(options)
          const iterator = list && typeof list.next === "function" ? list : list[Symbol.iterator]()
          const entries = []
          charge(budget, 64)
          for (;;) {
            const step = iterator.next()
            if (step.done) break
            const pair = step.value
            let key
            let value
            if (Array.isArray(pair)) {
              key = pair[0]
              value = pair[1]
            } else if (pair && typeof pair === "object") {
              key = pair.key
              value = pair.value
            } else {
              throw invalid()
            }
            if (typeof key !== "string") throw invalid()
            budget.rows += 1
            if (budget.rows > 10000) throw limited()
            charge(budget, jsonStringBytes(key) + 18)
            entries.push({ key, value: encodeValue(value, budget) })
          }
          return { ok: true, entries }
        }
        const runCommit = (storage, request, budget) => {
          if (typeof storage.transactionSync !== "function") throw unavailable()
          const ops = request.batch
          if (!Array.isArray(ops)) throw invalid()
          if (ops.length > 1000) throw limited()
          const results = []
          charge(budget, 64)
          storage.transactionSync(() => {
            for (const op of ops) {
              if (!op || typeof op !== "object") throw invalid()
              charge(budget, 32)
              if (op.op === "sql") {
                results.push(runSql(storage, op, budget))
              } else if (op.op === "kv_put") {
                const kv = kvStore(storage)
                if (typeof op.key !== "string") throw invalid()
                kv.put(op.key, decodeValue(op.value))
              } else if (op.op === "kv_delete") {
                const kv = kvStore(storage)
                if (typeof op.key !== "string") throw invalid()
                kv.delete(op.key)
              } else {
                throw invalid()
              }
            }
          })
          return { ok: true, results }
        }
        let bytes
        const cached = scope.objectStoragePending
        if (cached && cached.request === requestText) {
          bytes = cached.bytes
        } else {
          scope.objectStoragePending = undefined
          let request
          try {
            request = JSON.parse(requestText)
          } catch {
            return -2
          }
          let response
          const budget = newBudget()
          try {
            if (!request || typeof request !== "object" || typeof request.op !== "string")
              throw invalid()
            charge(budget, 512)
            switch (request.op) {
              case "sql": {
                const result = runSql(scope.ctx.storage, request, budget)
                response = {
                  ok: true,
                  rows: result.rows,
                  columns: result.columns,
                  rows_read: result.rows_read,
                  rows_written: result.rows_written,
                }
                break
              }
              case "kv_get": {
                const kv = kvStore(scope.ctx.storage)
                if (typeof request.key !== "string") throw invalid()
                const value = kv.get(request.key)
                charge(budget, 64)
                if (value === undefined) response = { ok: true, present: false }
                else response = { ok: true, present: true, value: encodeValue(value, budget) }
                break
              }
              case "kv_put": {
                const kv = kvStore(scope.ctx.storage)
                if (typeof request.key !== "string") throw invalid()
                kv.put(request.key, decodeValue(request.value))
                response = { ok: true }
                break
              }
              case "kv_delete": {
                const kv = kvStore(scope.ctx.storage)
                if (typeof request.key !== "string") throw invalid()
                response = { ok: true, deleted: !!kv.delete(request.key) }
                break
              }
              case "kv_list":
                response = runKvList(scope.ctx.storage, request, budget)
                break
              case "commit":
                response = runCommit(scope.ctx.storage, request, budget)
                break
              default:
                throw invalid()
            }
          } catch (error) {
            if (error === unsafe) {
              response = failReply("ObjectStorageLimitExceeded", "")
            } else {
              const name = typeof error?.name === "string" ? error.name : ""
              const message = String(error?.message ?? "")
              response = failReply(name, message.length > 4096 ? message.slice(0, 4096) : message)
            }
          }
          let text
          try {
            text = JSON.stringify(response)
          } catch {
            text = '{"ok":false,"error_name":"ObjectStorageLimitExceeded","error_message":""}'
          }
          bytes = encoder.encode(text)
          if (bytes.length > responseLimit) {
            bytes = encoder.encode(
              '{"ok":false,"error_name":"ObjectStorageLimitExceeded","error_message":""}',
            )
          }
        }
        if (bytes.length > capacity) {
          scope.objectStoragePending = { request: requestText, bytes }
          return -bytes.length - 16
        }
        if (scope.objectStoragePending) scope.objectStoragePending = undefined
        new Uint8Array(wasm.memory.buffer, outPtr >>> 0, bytes.length).set(bytes)
        return bytes.length
      },

      blood_object_save(id, ptr, size) {
        const scope = invocations.get(id)
        if (!scope?.objectTurn || !size || size > 65536) return 0
        scope.snapshot = new Uint8Array(wasm.memory.buffer, ptr >>> 0, size).slice()
        return 1
      },
      // @end
      // @alarm
      blood_object_alarm(id, action, at_ms) {
        const scope = invocations.get(id)
        if (!scope?.objectTurn) return 3
        if (scope.alarm !== undefined) return 1
        if (action === 0) {
          if (typeof at_ms !== "bigint" || at_ms < 0n || at_ms > 8640000000000000n) return 2
          scope.alarm = { kind: "set", at: Number(at_ms) }
          return 0
        }
        if (action === 1) {
          scope.alarm = { kind: "cancel" }
          return 0
        }
        return 3
      },
      // @end
      blood_log_record(level, ptr, length) {
        try {
          const bytes = new Uint8Array(wasm.memory.buffer, ptr >>> 0, length >>> 0)
          console[levels[level]](JSON.parse(decoder.decode(bytes)))
        } catch {}
      },
      blood_span_start(ptr, length, fields, size, ids, capacity) {
        if (capacity !== 24 || invocations.size !== 1 || length > 64 || size > 16384) return 0
        const scope = invocations.values().next().value
        let span
        try {
          const name = decoder.decode(new Uint8Array(wasm.memory.buffer, ptr >>> 0, length))
          span = scope.ctx?.tracing?.startSpan?.(name)
          if (!span) return 0
          const { traceId, spanId } = span.spanContext()
          if (
            typeof traceId !== "string" ||
            typeof spanId !== "string" ||
            !/^[0-9a-f]{32}$/.test(traceId) ||
            !/^[0-9a-f]{16}$/.test(spanId) ||
            /^0+$/.test(traceId) ||
            /^0+$/.test(spanId)
          )
            return 0
          const id = BigInt("0x" + spanId)
          const out = new DataView(wasm.memory.buffer, ids >>> 0, capacity)
          out.setBigUint64(0, BigInt("0x" + traceId.slice(0, 16)), true)
          out.setBigUint64(8, BigInt("0x" + traceId.slice(16)), true)
          out.setBigUint64(16, id, true)
          const spans = (scope.spans ??= new Map())
          if (spans.size >= 16 || spans.has(id)) return 0
          if (size)
            span.setAttributes(
              JSON.parse(decoder.decode(new Uint8Array(wasm.memory.buffer, fields >>> 0, size))),
            )
          spans.set(id, span)
          span = undefined
          return 1
        } catch {
          return 0
        } finally {
          endSpan(span, false)
        }
      },
      blood_span_end(raw, failed, fields, size) {
        const spans = invocations.size === 1 && invocations.values().next().value.spans
        const id = BigInt.asUintN(64, raw)
        const span = spans && spans.get(id)
        if (!span) return
        spans.delete(id)
        try {
          if (size && size <= 16384)
            span.setAttributes(
              JSON.parse(decoder.decode(new Uint8Array(wasm.memory.buffer, fields >>> 0, size))),
            )
        } catch {}
        endSpan(span, failed)
      },
      blood_console_write(level, ptr, length) {
        try {
          const message = new Uint8Array(wasm.memory.buffer, ptr >>> 0, length >>> 0)
          console[levels[level]](decoder.decode(message))
        } catch {}
      },
      blood_pass_through(id) {
        const scope = invocations.get(id)
        if (scope.kind || scope.objectTurn) {
          scope.invalid = true
          return
        }
        scope.ctx.passThroughOnException()
        scope.passthrough = true
      },
      // @email
      blood_email_reject(id, ptr, length) {
        if (length >>> 0 > 256) return 8
        const reason = exactDecoder.decode(new Uint8Array(wasm.memory.buffer, ptr >>> 0, length))
        return rejectEmail(invocations.get(id), reason)
      },
      // @events
      blood_delivery(id, action, index, delay) {
        const { kind, trigger } = invocations.get(id)
        if (kind === "scheduled" && action === 4) {
          trigger.noRetry()
          return 0
        }
        if (kind !== "queue") return 2
        const message = trigger.messages[index >>> 0]
        if (action < 2 && !message) return 1
        const options = delay < 0 ? undefined : { delaySeconds: delay }
        // Apply immediately: a subsequent trap or rejected wait must preserve
        // explicit acknowledgements. Workers arbitrates repeated decisions.
        switch (action) {
          case 0:
            message.ack()
            break
          case 1:
            message.retry(options)
            break
          case 2:
            trigger.ackAll()
            break
          case 3:
            trigger.retryAll(options)
            break
          default:
            return 2
        }
        return 0
      },
      // @end
      blood_now_ms() {
        return BigInt(Date.now())
      },
      blood_request_id() {
        return invocations.values().next().value.requestId ?? 0n
      },
      blood_retain_controller(id) {
        invocations.values().next().value.controllers.push(id)
      },
      blood_watch_request(id) {
        const scope = invocations.values().next().value
        if (scope.requestId || !id) throw new TypeError("Invalid request signal registration")
        scope.requestId = id
        scope.disconnect = () => {
          if (!retired) inScope(scope.id, scope, () => callWasm(wasm.worker_abort_request, id))
        }
        scope.signal?.addEventListener("abort", scope.disconnect, { once: true })
      },
      blood_abort_schedule(milliseconds, id) {
        const scope = invocations.size === 1 && invocations.values().next().value
        if (!scope?.timers) throw new TypeError("Abort timer outside a Fetch turn")
        // Only outbound fetches need host callbacks; Wasm owns the public signal.
        const timer = { id, listeners: undefined, fired: false }
        scope.timers.set(BigInt.asUintN(64, id).toString(), timer)
        // Avoid narrowing a long timeout to a signed 32-bit delay.
        function arm(remaining) {
          const delay = remaining > 2147483647n ? 2147483647n : remaining
          timer.handle = setTimeout(() => {
            if (!scope.timers) return
            if (remaining > delay) return arm(remaining - delay)
            try {
              if (!retired) inScope(scope.id, scope, () => callWasm(wasm.worker_abort_timer, id))
            } finally {
              // A trap must not leave the outbound request waiting on its origin.
              timer.fired = true
              if (timer.listeners) {
                for (const expire of timer.listeners) expire()
                timer.listeners = undefined
              }
            }
          }, Number(delay))
        }
        arm(BigInt.asUintN(64, milliseconds))
      },
      // Read exactly one explicitly requested data field. Never inspect a
      // binding's methods or serialize the invocation environment.
      blood_env_read(id, ptr, length, kind, out, capacity) {
        const scope = invocations.get(id)
        if (!scope?.env) return -4
        try {
          const env = scope.env
          const name = exactDecoder.decode(new Uint8Array(wasm.memory.buffer, ptr >>> 0, length))
          if (!Object.hasOwn(env, name)) return -1
          /* SECRET_GUARDS */
          const value = kind === 3 || kind === 4 ? undefined : env[name]
          let text
          if (kind === 3) {
            const target = (() => {
              switch ("version_metadata:" + name) {
                /* VERSION_METADATA */
              }
            })()
            if (!target) return -2
            text = JSON.stringify({ id: target.id, tag: target.tag, timestamp: target.timestamp })
          } else if (kind === 4) {
            const target = (() => {
              switch ("hyperdrive:" + name) {
                /* HYPERDRIVE */
              }
            })()
            if (!target) return -2
            text = target.connectionString
            if (typeof text !== "string") return -2
          } else if (kind === 1) {
            if (!value || typeof value !== "object") return -2
            const proto = Object.getPrototypeOf(value)
            if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return -2
            try {
              text = JSON.stringify(value)
              if (text === undefined) return -5
            } catch {
              return -5
            }
          } else {
            if (typeof value !== "string") return -2
            text = value
          }
          if (text.length > 65536) return text.length
          const bytes = encoder.encode(text)
          const size = bytes.length
          if (size <= capacity >>> 0) {
            new Uint8Array(wasm.memory.buffer, out >>> 0, size).set(bytes)
          }
          if (kind === 2 || kind === 4) bytes.fill(0)
          return size
        } catch {
          return -4
        }
      },
      blood_analytics_write(id, namePtr, nameLength, payloadPtr, payloadLength) {
        const scope = invocations.get(id)
        if (!scope?.env) return 15
        try {
          const env = scope.env
          const memory = wasm.memory.buffer
          if (payloadLength >>> 0 > 262144) return 7
          const name = exactDecoder.decode(new Uint8Array(memory, namePtr >>> 0, nameLength >>> 0))
          const payload = JSON.parse(
            exactDecoder.decode(new Uint8Array(memory, payloadPtr >>> 0, payloadLength >>> 0)),
          )
          if (
            !payload ||
            typeof payload !== "object" ||
            !Array.isArray(payload.blobs) ||
            !Array.isArray(payload.doubles) ||
            !Array.isArray(payload.indexes)
          )
            return 8
          if (!Object.hasOwn(env, name)) return 12
          const target = (() => {
            switch ("analytics:" + name) {
              /* ANALYTICS */
            }
          })()
          if (!target) return 13
          if ((scope.analyticsWrites ?? 0) >= 250) return 7
          target.writeDataPoint({
            blobs: payload.blobs,
            doubles: payload.doubles,
            indexes: payload.indexes,
          })
          scope.analyticsWrites = (scope.analyticsWrites ?? 0) + 1
          return 0
        } catch {
          return 9
        }
      },
      blood_wait_until(id, ptr, length, delay) {
        const current = invocations.get(id)
        if (!wasm.worker_wait_until) return 1
        if (current.tasks >= 16 || length >>> 0 > 65536 || delay >>> 0 > 30000) return 2
        const payload = new Uint8Array(wasm.memory.buffer, ptr >>> 0, length >>> 0).slice()
        current.ctx.waitUntil(
          instrument(current.ctx, "blood.wait_until", () =>
            runBackground(payload, delay, current.ctx),
          ),
        )
        current.tasks++
        return 0
      },
    },
  }).exports
  // Even blood_free can re-trap after an abandoned frame.
  // Mark the instance before any finally runs, including for thrown host imports.
  function callWasm(fn, ...args) {
    if (retired) throw new Error("Worker instance retired")
    try {
      // @web_host
      if (webHost) return webHost.run(() => fn(...args))
      // @end
      return fn(...args)
    } catch (error) {
      retired = true
      throw error
    }
  }

  wasm.__wasm_call_ctors?.()
  wasm.worker_start()

  function allocate(size) {
    const ptr = callWasm(wasm.blood_alloc, size, 16) >>> 0
    if (!ptr) throw new Error("Blood allocation failed")
    return ptr
  }

  const empty = new Uint8Array()

  // Only owned JSON crosses the timer boundary. Re-enter Wasm on a fresh stack.
  async function runBackground(payload, delay, ctx) {
    await scheduler.wait(delay)
    const ptr = allocate(payload.length)
    try {
      new Uint8Array(wasm.memory.buffer, ptr, payload.length).set(payload)
      const ok = inScope(0n, { ctx }, () => callWasm(wasm.worker_wait_until, ptr, payload.length))
      if (!ok) throw new Error("Invalid background payload")
    } finally {
      if (!retired) callWasm(wasm.blood_free, ptr, payload.length)
    }
  }

  function contextJSON(value) {
    try {
      return JSON.stringify(value) ?? ""
    } catch {
      // Non-JSON props must not break handlers that never inspect them.
      return ""
    }
  }

  function contextPacket(ctx) {
    const props = encoder.encode(contextJSON(ctx.props))
    const version = ctx.version == null ? null : encoder.encode(contextJSON(ctx.version))
    const metadata = new Uint8Array(5 + props.length + (version?.length ?? 0))
    new DataView(metadata.buffer).setUint32(0, props.length, true)
    metadata[4] = version === null ? 0 : 1
    metadata.set(props, 5)
    if (version !== null) metadata.set(version, 5 + props.length)
    return metadata
  }

  // No Wasm views, allocations or reply handles survive this synchronous call.
  // The second output is ResponseInit on fetch and the next owned state on pull.
  function exchange(
    first,
    second,
    cf,
    invoke,
    metadata = empty,
    head = empty,
    sensitive = false,
    objectTurn = false,
  ) {
    const size = 12 + first.length + second.length + cf.length + metadata.length + head.length
    const input = allocate(size)
    let handle = 0n,
      length,
      extra,
      flags
    try {
      const a = input + 12,
        b = a + first.length,
        c = b + second.length
      const bytes = new Uint8Array(wasm.memory.buffer)
      bytes.set(first, a)
      bytes.set(second, b)
      if (cf instanceof Uint8Array) bytes.set(cf, c)
      // @values
      // Buffered KV can supply owned chunks. Copy them straight into the
      // synchronous resume input, without allocating a joined JS buffer.
      else {
        let offset = c
        for (const chunk of cf.chunks) {
          bytes.set(chunk, offset)
          offset += chunk.byteLength
        }
      }
      // @end
      bytes.set(metadata, c + cf.length)
      const d = c + cf.length
      bytes.set(head, d + metadata.length)
      handle = callWasm(invoke, a, b, c, input, d, d + metadata.length)
      if (!handle) return null
      const sizes = new DataView(wasm.memory.buffer, input, 12)
      length = sizes.getUint32(0, true)
      extra = sizes.getUint32(4, true)
      flags = sizes.getUint32(8, true)
    } finally {
      if (sensitive) {
        // Reacquire memory after the call: Wasm growth can detach the old view.
        cf.fill(0)
        new Uint8Array(
          wasm.memory.buffer,
          input + 12 + first.length + second.length,
          cf.length,
        ).fill(0)
      }
      if (!retired) callWasm(wasm.blood_free, input, size)
    }
    try {
      if (flags === 24) {
        throw new TypeError(
          "Queue and Email operations require worker.QueueEvent; queue metrics require worker.QueueMetricsEvent; forwarding also requires an email handler",
        )
      }
      // A synthetic 500 would look like a completed turn and commit the snapshot.
      if (objectTurn && (flags || length > bodyLimit || extra > metadataLimit)) return null
      if (
        (wasm.worker_resume || wasm.worker_body) &&
        metadata.length &&
        flags === 0 &&
        (length > bodyLimit || extra > metadataLimit)
      ) {
        return {
          flags: 0,
          body: encoder.encode("Response exceeds SDK limits"),
          extra: encoder.encode('{"status":500}'),
        }
      }
      if (length <= outputChunkSize) {
        const capacity = Math.max(1, length + extra)
        const output = allocate(capacity)
        try {
          const present = callWasm(wasm.worker_read, handle, output, length, output + length, extra)
          const bytes = new Uint8Array(wasm.memory.buffer, output, capacity)
          return {
            body: present ? bytes.slice(0, length) : null,
            extra: bytes.slice(length, length + extra),
            flags,
          }
        } finally {
          if (!retired) callWasm(wasm.blood_free, output, capacity)
        }
      }
      const body = new Uint8Array(length)
      const extraBytes = new Uint8Array(extra)
      const capacity = outputChunkSize + extra
      const output = allocate(capacity)
      try {
        for (let offset = 0; offset < length; offset += outputChunkSize) {
          const chunk = Math.min(outputChunkSize, length - offset)
          const includeExtra = offset === 0
          const present = callWasm(
            wasm.worker_read_chunk,
            handle,
            offset,
            output,
            chunk,
            output + outputChunkSize,
            includeExtra ? extra : 0,
            includeExtra,
          )
          if (!present) throw new TypeError("Invalid buffered response read")
          const bytes = new Uint8Array(wasm.memory.buffer, output, capacity)
          body.set(bytes.subarray(0, chunk), offset)
          if (includeExtra) extraBytes.set(bytes.subarray(outputChunkSize, outputChunkSize + extra))
        }
      } finally {
        if (!retired) callWasm(wasm.blood_free, output, capacity)
      }
      return { body, extra: extraBytes, flags }
    } finally {
      if (!retired) callWasm(wasm.worker_drop, handle)
    }
  }

  // A fetch can return only one branch. Do not await sibling cancellation:
  // tee's cancellation promise may wait for the surviving reader to finish.
  function selectBranch(stream) {
    const [selected, unused] = stream.tee()
    unused.cancel().catch(() => {})
    return selected
  }

  // Cancelling the original socket-backed body can reset a reusable HTTP/1
  // connection before the response is delivered. Discard one chunk at a time
  // outside the response path. No Wasm state is retained by this task.
  async function drain(body) {
    return drainReader(body.getReader())
  }

  async function drainReader(reader) {
    try {
      while (!(await reader.read()).done) {}
    } catch {
      // Discard is best effort. workerd may close the upload immediately
      // after an early reply, even before the disconnect signal fires.
    } finally {
      reader.releaseLock()
    }
  }

  function liveBody(
    request,
    flags,
    state,
    trace,
    responseScope,
    source = request.body,
    uploadScope,
    pressure = null,
    onFinish,
  ) {
    const signal = request.signal
    const text = flags & 2 ? new TextDecoder() : null
    const decoded = flags & 16 ? new TextDecoder() : null
    const callback = flags & 8
    let input = flags & 32 ? new Response(state).body : flags & 1 ? source : null
    if (input && flags & 4) input = selectBranch(input)
    let reader,
      readSize = 0,
      reserved = 0
    if (responseScope?.largeRead) {
      // Keep cancellation on the reader, even while the origin is silent.
      // BYOB allows a larger read without waiting for a minimum byte count.
      try {
        reader = input.getReader({ mode: "byob" })
        readSize = initialRead
      } catch (error) {
        if (!(error instanceof TypeError) || input.locked) throw error
      }
    }
    reader ??= input?.getReader()
    function read() {
      if (!readSize) return reader.read()
      // Only one read is outstanding. Return its reservation on the next
      // pull or in finish, including when a read fails or is cancelled.
      relayAvailable += reserved
      reserved = Math.min(readSize - initialRead, relayAvailable)
      relayAvailable -= reserved
      try {
        return reader.read(new Uint8Array(initialRead + reserved))
      } catch (error) {
        return Promise.reject(error)
      }
    }
    let closed = false,
      controller,
      pending = empty,
      firstRead,
      eof = false,
      terminal = false

    function step(chunk, done, cancelled) {
      if (!callback) return chunk
      if (done) terminal = true
      let result
      try {
        result = inScope(0n, { ctx: responseScope?.ctx ?? uploadScope?.ctx }, () =>
          exchange(state, chunk, empty, (a, b, _, out) =>
            wasm.worker_pull(a, state.length, b, chunk.length, done, cancelled, out, out + 4),
          ),
        )
        if (!result) throw new TypeError("Blood stream pull failed")
      } catch (error) {
        terminal = true
        throw error
      }
      state = result.extra
      return result.body
    }

    async function finish(cancelled, reason, status = cancelled ? "cancelled" : "ok") {
      if (closed) return
      closed = true
      signal?.removeEventListener("abort", abort)
      pending = empty
      firstRead = undefined
      // Closing ends this relay's share of the read budget. Upstream
      // cancellation can settle later, including after a disconnect.
      relayAvailable += reserved
      try {
        try {
          if (cancelled && !terminal) step(empty, true, true)
        } finally {
          if (reader) {
            if (!eof && uploadScope?.discarding && !signal?.aborted) {
              // A terminal reply is not an explicit cancel. Finish discarding
              // the socket upload outside the response path.
              await drainReader(reader)
            } else {
              try {
                if (!eof) await reader.cancel(reason)
              } finally {
                reader.releaseLock()
              }
            }
          }
        }
      } catch (error) {
        status = "error"
        throw error
      } finally {
        state = empty
        if (pressure?.input) pressure.input.done = true
        onFinish?.()
        trace?.end(status)
        if (responseScope) releaseSources(responseScope)
      }
    }

    function abort() {
      controller.error(signal.reason)
      finish(true, signal.reason).catch(() => {})
    }

    const stream = new ReadableStream(
      {
        type: "bytes",
        start(target) {
          controller = target
          if (signal?.aborted) abort()
          else {
            signal?.addEventListener("abort", abort, { once: true })
            // Disturb the transferred input before returning from fetch. Otherwise
            // Wrangler's unused-body middleware tries to take a second reader.
            if (responseScope && reader) firstRead = read()
            firstRead?.catch((error) => {
              if (!closed) {
                target.error(error)
                finish(true, error, "error").catch(() => {})
              }
            })
          }
        },
        async pull(target) {
          try {
            while (!closed) {
              if (reader && !eof && !pending.length) {
                if (pressure?.input && pressureBlocked(pressure.input)) throw pressureLimitError()
                const next = await (firstRead ?? read())
                firstRead = undefined
                if (closed) return
                eof = next.done
                pending = next.value ?? empty
                // Back off after a short read, including a stalled origin
                // that sends small pieces despite a large Content-Length.
                if (readSize)
                  readSize = Math.min(maxRelayRead, Math.max(initialRead, pending.length * 2))
                if (pressure?.input) {
                  if (eof) pressure.input.done = true
                  else chargePressure(pressure.input, pending.length)
                }
              }
              let chunk = readSize ? pending : pending.subarray(0, 65536)
              pending = pending.length === chunk.length ? empty : pending.subarray(chunk.length)
              if (text) chunk = encoder.encode(text.decode(chunk, { stream: !eof }))
              // A truncated UTF-8 suffix flushes a replacement character. Deliver
              // that as data before the transform's separate, empty EOF call.
              const done = eof && !chunk.length
              if (reader && !eof && !chunk.length) continue
              let output = step(chunk, done, false)
              const end = done || output === null
              if (!reader && !end && !output.length)
                throw new TypeError("Blood pull must produce bytes or close")
              if (decoded)
                output = encoder.encode(decoded.decode(output ?? empty, { stream: !end }))
              const emitted = output?.length
              // A byte controller transfers the entire backing buffer. Keep any
              // unread suffix of the host chunk attached for the next pull.
              if (emitted) target.enqueue(pending.length ? output.slice() : output)
              if (end) {
                target.close()
                target.byobRequest?.respond(0)
                await finish(false)
              }
              if (emitted) return
            }
          } catch (error) {
            if (!closed) {
              target.error(error)
              await finish(true, error, "error").catch(() => {})
            }
          }
        },
        cancel(reason) {
          // HEAD deliberately releases the producer without sending a body.
          return finish(true, reason, request.method === "HEAD" ? "skipped" : "cancelled")
        },
      },
      { highWaterMark: 0 },
    )
    return !reader && flags & 4 ? selectBranch(stream) : stream
  }

  // The selector sees metadata only. Release its input before waiting for a
  // buffered upload; the user handler is entered exactly once, after selection.
  function wantsStream(head, cf, invocation) {
    if (!wasm.worker_stream) return STREAMING
    const size = head.length + cf.length
    const ptr = allocate(size)
    try {
      const bytes = new Uint8Array(wasm.memory.buffer)
      bytes.set(head, ptr)
      bytes.set(cf, ptr + head.length)
      const result = callWasm(
        wasm.worker_stream,
        ptr,
        head.length,
        ptr + head.length,
        cf.length,
        invocation,
      )
      if (result < 0) throw new TypeError("Invalid request metadata")
      return result === 1
    } finally {
      if (!retired) callWasm(wasm.blood_free, ptr, size)
    }
  }

  // A host wait retains owned bytes only. No Wasm views, reply handles or
  // suspended frames survive across turns.
  const bodyLimit = 4 * 1024 * 1024
  const metadataLimit = 128 * 1024
  const stepFlag = {
    rpc: 250,
    rateLimit: 251,
    sendEmail: 252,
    queueMetrics: 253,
    ai: 254,
    workflow: 247,
    cache: 32,
    fetch: 64,
    store: 96,
    stream: 160,
    secret: 240,
    queue: 248,
    email: 249,
  }

  function isStep(flags) {
    return flags >= stepFlag.cache && flags < 256
  }

  function takeSource(scope, request, mode) {
    const id = mode >>> 8
    if (id) {
      const body = scope.downloads.get(id)
      if (!body || body.locked) throw new TypeError("Unavailable object stream")
      scope.downloads.delete(id)
      return body
    }
    if (!scope.pendingBody || request.body.locked) throw new TypeError("Unavailable request stream")
    scope.pendingBody = false
    return request.body
  }

  function discardDownloads(scope, keep = 0) {
    for (const [id, body] of scope.downloads) {
      if (id === keep) continue
      scope.downloads.delete(id)
      scope.ctx.waitUntil(body.cancel().catch(() => {}))
    }
  }

  function fixedBody(scope, stream, length, signal) {
    if (length == null) return stream
    if (!Number.isSafeInteger(length) || length < 0) throw new RangeError("Invalid stream length")
    const { readable, writable } = new FixedLengthStream(length)
    // The consumer observes short/long writes via the readable. Cancelling it
    // cancels the source via pipeTo, including when a binding rejects early.
    scope.ctx.waitUntil(stream.pipeTo(writable, { signal }).catch(() => {}))
    return readable
  }

  // @steps
  function uploadBody(
    scope,
    request,
    mode,
    state,
    length,
    requireLength = false,
    signal = request.signal,
  ) {
    if (!mode) return state
    if (mode === 16 || (mode & 8 && !HAS_PULL)) throw new TypeError("Unavailable stream")
    if (length != null && !Number.isSafeInteger(length))
      throw new RangeError("Invalid stream length")
    const native = (mode & 255) === 1
    if (
      requireLength &&
      length == null &&
      (!native || (mode === 1 && !request.headers.has("content-length")))
    ) {
      throw new TypeError("Expected a known-length upload")
    }
    const input = mode & 1 ? takeSource(scope, request, mode) : null
    if (native && length == null) return input
    const stop = new AbortController()
    const abort = () => stop.abort(signal.reason)
    if (signal?.aborted) abort()
    else signal?.addEventListener("abort", abort, { once: true })
    scope.stopUpload = () => {
      signal?.removeEventListener("abort", abort)
      stop.abort()
    }
    const body = native
      ? input
      : liveBody(
          { signal: stop.signal, method: request.method },
          mode,
          state,
          undefined,
          undefined,
          input,
        )
    return fixedBody(scope, body, length, stop.signal)
  }

  function finishUpload(scope, request, body) {
    // Only one operation runs per invocation at a time. A host binding can
    // reject while holding the readable lock, so also stop the producer.
    scope.stopUpload?.()
    scope.stopUpload = undefined
    if (!body || body.locked || typeof body.cancel !== "function") return
    if (body === request.body) scope.ctx.waitUntil(drain(body))
    else scope.ctx.waitUntil(body.cancel().catch(() => {}))
  }

  function registerSource(scope, body) {
    if (scope.nextSource > 0xffffff) throw new RangeError("Stream ID exhausted")
    const id = scope.nextSource++
    scope.downloads.set(id, body)
    return id
  }
  const cacheCode = {
    miss: 0,
    hit: 1,
    put: 2,
    absent: 3,
    deleted: 4,
    used: 5,
    stream: 6,
    limit: 7,
    invalid: 8,
    host: 9,
    aborted: 10,
    timeout: 11,
  }

  async function boundedBody(body, coalesce = true) {
    if (!body) return empty
    let reader
    if (coalesce) {
      try {
        reader = body.getReader({ mode: "byob" })
      } catch (error) {
        if (!(error instanceof TypeError) || body.locked) throw error
      }
      if (reader && typeof reader.readAtLeast !== "function") {
        reader.releaseLock()
        reader = undefined
      }
    }
    const byob = reader !== undefined
    reader ??= body.getReader()
    const chunks = []
    let size = 0
    try {
      for (;;) {
        // Start at 4 KiB and grow with bytes received to amortize reads.
        // Cap the pending buffer at 64 KiB for stalled origins, and never
        // wait for more bytes than would prove overflow.
        const length = Math.min(size + 4096, 65536, bodyLimit + 1 - size)
        const { done, value } = await (byob
          ? reader.readAtLeast(length, new Uint8Array(length))
          : reader.read())
        if (done) break
        size += value.byteLength
        if (size > bodyLimit) {
          await reader.cancel()
          return null
        }
        if (value.byteLength) chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    return bytes
  }

  async function hostResponse(response, scope, live, body = response.body, plainFetch = false) {
    const source = live && body ? registerSource(scope, body) : 0
    if (source && plainFetch && !tracing && declaredAbove(response, 65536)) {
      scope.largeFetch = source
    }
    const bytes = source ? empty : await boundedBody(response.body)
    if (!bytes) return { code: cacheCode.limit }
    const info = encoder.encode(
      JSON.stringify({
        source,
        status: response.status,
        status_text: response.statusText,
        url: response.url,
        redirected: response.redirected === true,
        type_: response.type ?? "default",
        headers: [...response.headers],
        present: response.body !== null,
        cf: response.cf ?? null,
      }),
    )
    return info.length > metadataLimit
      ? { code: cacheCode.limit }
      : { code: cacheCode.hit, bytes, info }
  }

  async function cacheOperation(op, body, scope, request) {
    if (op.reject) return { code: op.reject }
    let input
    try {
      const cache = scope.openCache
        ? await scope.openCache({ resource: caches, name: op.name })
        : caches.default
      const key = new Request(op.url, {
        method: op.method,
        headers: op.headers,
        cf: op.cf ?? undefined,
      })
      const options = { ignoreMethod: op.ignoreMethod }
      let response
      if (op.response) {
        input = uploadBody(scope, request, op.mode, body, op.response.exact_length)
        response = new Response(input, op.response)
      }
      const result = await scope.cacheCall({ resource: cache, key, options, response })
      if (result instanceof Response) return await hostResponse(result, scope, op.stream_response)
      return { code: result || response ? op.success : op.absent }
    } catch (error) {
      return { code: cacheCode.host, info: encoder.encode(error?.name ?? "") }
    } finally {
      finishUpload(scope, request, input)
    }
  }

  function fetchBinding(env, op) {
    if (!op.binding || !Object.hasOwn(env, op.binding)) return
    switch (op.family + ":" + op.binding) {
      /* FETCHERS */
    }
  }

  async function outbound(op, body, scope, original) {
    if (op.kind === "unsupportedIntegrity") {
      return { code: cacheCode.invalid, info: encoder.encode("Unsupported request integrity") }
    }
    if (op.kind === "unsupportedCache" || op.cache === "invalid") {
      return { code: cacheCode.invalid, info: encoder.encode("Unsupported request cache mode") }
    }
    if (op.kind === "invalidDispatchLimit") return { code: cacheCode.limit }
    if (op.kind === "invalidDispatch") {
      return { code: cacheCode.invalid, info: encoder.encode("Invalid dispatch request") }
    }
    const incoming = original.signal
    if (op.kind === "timeout") return { code: cacheCode.timeout }
    const signal = op.follows_request ? incoming : undefined
    if (op.kind === "aborted" || signal?.aborted) return { code: cacheCode.aborted }
    if (op.kind === "used") return { code: cacheCode.used }
    if (op.kind === "stream") return { code: cacheCode.stream }
    if (op.kind === "limit") return { code: cacheCode.limit }
    const controller = new AbortController()
    const abort = () => controller.abort(signal.reason)
    signal?.addEventListener("abort", abort, { once: true })
    const timers = []
    let expired = false
    const expire = () => {
      if (controller.signal.aborted) return
      expired = true
      controller.abort(new DOMException("Operation timed out", "TimeoutError"))
    }
    let sending = false,
      input,
      transferred = false
    function detach() {
      for (const timer of timers) {
        const listeners = timer.listeners
        if (listeners?.delete(expire) && !listeners.size) timer.listeners = undefined
      }
      signal?.removeEventListener("abort", abort)
      scope.transfers.delete(detach)
      if (scope.handedOff && !scope.transfers.size && scope.timers) {
        for (const timer of scope.timers.values()) clearTimeout(timer.handle)
      }
    }
    try {
      for (const id of op.timer_ids) {
        const timer = scope.timers.get(id)
        if (!timer) return { code: cacheCode.invalid }
        if (timer.fired) return { code: cacheCode.timeout }
        ;(timer.listeners ??= new Set()).add(expire)
        timers.push(timer)
      }
      const url = new URL(op.url)
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
        throw new TypeError("Expected an HTTP(S) URL without credentials")
      }
      // Resolve only after admission and before claiming a live upload.
      // A denied binding must never fall back to the public network.
      let target = op.family === "" ? null : fetchBinding(scope.env, op)
      if (op.family === "durable" && target) {
        // Reconstruct from the validated ID, never a request-controlled URL.
        target = target.get(target.idFromString(op.object_id))
      }
      if (op.family !== "" && !target) {
        return { code: cacheCode.invalid, info: encoder.encode("Unavailable fetch binding") }
      }
      if (op.family === "dispatch") {
        // Blood validates target, props and limits before packing. The
        // generated selector exposes only declared namespaces; resolve one
        // synchronous stub for this invocation and fail closed on anything
        // else before upload. Never await get(): it is synchronous by contract.
        const dispatch = op.dispatch
        if (
          !dispatch ||
          typeof dispatch !== "object" ||
          typeof dispatch.target !== "string" ||
          !dispatch.target
        ) {
          return { code: cacheCode.invalid, info: encoder.encode("Invalid dispatch request") }
        }
        let args = {}
        if (dispatch.props) {
          let props
          try {
            props = JSON.parse(dispatch.props)
          } catch {
            return { code: cacheCode.invalid, info: encoder.encode("Invalid dispatch request") }
          }
          if (props === null || typeof props !== "object" || Array.isArray(props)) {
            return { code: cacheCode.invalid, info: encoder.encode("Invalid dispatch request") }
          }
          args = { props }
        }
        let options
        if (dispatch.cpu_ms || dispatch.sub_requests) {
          options = { limits: {} }
          if (dispatch.cpu_ms) options.limits.cpuMs = dispatch.cpu_ms
          if (dispatch.sub_requests) options.limits.subRequests = dispatch.sub_requests
        }
        let stub
        try {
          if (typeof target.get !== "function") {
            return { code: cacheCode.invalid, info: encoder.encode("Unavailable dispatch target") }
          }
          stub = target.get(dispatch.target, args, options)
          if (
            stub === null ||
            (typeof stub !== "object" && typeof stub !== "function") ||
            typeof stub.then === "function" ||
            typeof stub.fetch !== "function"
          ) {
            // A rejected Promise from a synchronous get contract must not
            // surface as an unhandled rejection. Observe native promises only;
            // arbitrary thenables are rejected without invoking then().
            if (stub instanceof Promise) stub.catch(() => {})
            return { code: cacheCode.invalid, info: encoder.encode("Unavailable dispatch target") }
          }
        } catch {
          return { code: cacheCode.invalid, info: encoder.encode("Unavailable dispatch target") }
        }
        target = stub
      }
      const headers = new Headers(op.headers)
      // Error mode is enforced here even on compatibility dates where the
      // native Request constructor supports only manual and follow.
      input = uploadBody(scope, original, op.mode, body, op.exact_length, false, controller.signal)
      const request = new Request(url.href, {
        method: op.method,
        headers,
        body: input,
        redirect: op.redirect === "follow" ? "follow" : "manual",
        cache: op.cache || undefined,
        signal: controller.signal,
        duplex: op.mode ? "half" : undefined,
      })
      sending = true
      const response = target ? await target.fetch(request) : await fetch(request)
      if (op.redirect === "error" && [301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel()
        throw new TypeError("Redirect rejected")
      }
      if (op.stream_response && response.body && (signal || timers.length)) {
        scope.transfers.add(detach)
        const tracked = liveBody(
          request,
          1,
          empty,
          undefined,
          undefined,
          response.body,
          undefined,
          null,
          detach,
        )
        transferred = true
        return await hostResponse(response, scope, true, tracked)
      }
      return await hostResponse(response, scope, op.stream_response, response.body, !target)
    } catch (error) {
      if (controller.signal.aborted)
        return { code: expired ? cacheCode.timeout : cacheCode.aborted }
      return {
        code: sending ? cacheCode.host : cacheCode.invalid,
        info: encoder.encode(sending ? "HTTP request failed" : "Invalid HTTP request"),
      }
    } finally {
      finishUpload(scope, original, input)
      if (!transferred) detach()
    }
  }

  // @end
  function inScope(id, scope, call) {
    if (retired) throw new Error("Worker instance retired")
    invocations.set(id, scope)
    try {
      const result = call()
      // Report misuse only after exchange releases its reply handle. Throwing
      // from a Wasm import would retire unrelated in-flight invocations.
      if (scope.invalid) throw new TypeError("Pass-through requires Fetch")
      return result
    } catch (error) {
      if (error instanceof WebAssembly.RuntimeError) retired = true
      throw error
    } finally {
      // A trap can skip Blood defer. Scoped std.Log spans never cross a wait.
      if (scope.spans?.size) {
        for (const span of scope.spans.values()) endSpan(span, true)
        scope.spans.clear()
      }
      invocations.delete(id)
    }
  }

  const bodyFlag = { buffer: 17, read: 18, more: 19 }
  const aggregateLimit = 16 * 1024 * 1024
  let bufferedCapacity = 0

  function declaredAbove(message, limit) {
    const length = message.headers.get("content-length")
    return length !== null && /^\d+$/.test(length) && Number(length) > limit
  }

  function tooLarge() {
    return new Response("Request body exceeds limit", { status: 413 })
  }

  // Interrupt pending reads as well as handling hosts that report disconnects
  // directly through reader.read(). The owner releases the lock in finally.
  function watchUpload(reader, signal, onAbort) {
    const abort = () => {
      onAbort?.()
      reader.cancel(signal.reason).catch(() => {})
    }
    if (signal?.aborted) abort()
    else signal?.addEventListener("abort", abort, { once: true })
    return () => {
      signal?.removeEventListener("abort", abort)
      reader.releaseLock()
    }
  }

  // Account the retained staging buffer, not the declared length. No reservation
  // survives the synchronous handoff to Blood, including error and trap paths.
  async function bufferRequest(request, scope, limit, consume) {
    if (!request.body) return consume(empty)
    if (declaredAbove(request, limit)) return tooLarge()
    const reader = request.body.getReader()
    let buffer = empty,
      used = 0
    // The host can abandon a pending read on disconnect. Drop the allocation
    // with its charge; a late finally then subtracts zero. Check the signal
    // before accepting either data or EOF from that read.
    function releaseBuffer() {
      bufferedCapacity -= buffer.length
      buffer = empty
    }
    // Keep the chunk and temporary growth allocation off the suspended
    // async frame. Otherwise V8 can retain them even after releaseBuffer().
    function accept({ done, value }) {
      if (request.signal?.aborted) {
        scope.pendingBody = false
        throw request.signal.reason
      }
      if (done) {
        scope.pendingBody = false
        return consume(buffer.subarray(0, used))
      }
      const next = used + value.byteLength
      if (next > limit) return tooLarge()
      if (next > buffer.length) {
        // Keep tiny uploads in a small tier; once the total exceeds 4 KiB,
        // mirror the original growth from the 64 KiB floor for a tiny prior buffer.
        const previous =
          buffer.length > 0 && buffer.length <= 4096 && next > 65536 ? 65536 : buffer.length
        const capacity =
          next <= 4096
            ? Math.min(limit, 4096, Math.max(next, 1024, previous * 2))
            : Math.min(limit, Math.max(next, 65536, previous * 2))
        const growth = capacity - buffer.length
        if (bufferedCapacity + growth > aggregateLimit) {
          return new Response("Request buffering capacity exhausted", { status: 503 })
        }
        const larger = new Uint8Array(capacity)
        larger.set(buffer.subarray(0, used))
        bufferedCapacity += growth
        buffer = larger
      }
      buffer.set(value, used)
      used = next
    }
    const release = watchUpload(reader, request.signal, releaseBuffer)
    try {
      for (;;) {
        const reply = accept(await reader.read())
        if (reply !== undefined) return reply
      }
    } finally {
      releaseBuffer()
      release()
    }
  }

  // @body
  async function runBody(plan, id, request, scope, metadata, head, cf) {
    const max = new DataView(plan.extra.buffer, plan.extra.byteOffset, 4).getUint32(0, true)
    let state = plan.extra.subarray(4)
    function turn(kind, bytes = empty) {
      // Only the buffered event needs a reconstructed Request.
      const h = kind === 0 ? head : empty
      const c = kind === 0 ? cf : empty
      return inScope(id, scope, () =>
        exchange(
          state,
          bytes,
          c,
          (a, b, p, out, d, e) =>
            wasm.worker_body(
              a,
              state.length,
              b,
              bytes.length,
              p,
              c.length,
              d,
              metadata.length,
              e,
              h.length,
              kind,
              id,
              request.method === "HEAD",
              out,
              out + 4,
              out + 8,
            ),
          metadata,
          h,
        ),
      )
    }
    if (plan.flags === bodyFlag.buffer) {
      return bufferRequest(request, scope, Math.min(bodyLimit, max), (bytes) => turn(0, bytes))
    }
    const limit = Math.min(max, 64 * 1024 * 1024)
    if (!request.body) return turn(2)
    if (declaredAbove(request, limit)) return tooLarge()
    const reader = request.body.getReader()
    const release = watchUpload(reader, request.signal)
    let total = 0
    try {
      for (;;) {
        let next
        try {
          next = await reader.read()
        } catch (error) {
          scope.pendingBody = false
          turn(3)
          throw error
        }
        if (request.signal?.aborted) {
          scope.pendingBody = false
          turn(3)
          throw request.signal.reason
        }
        if (next.done) {
          scope.pendingBody = false
          return turn(2)
        }
        total += next.value.byteLength
        if (total > limit) return tooLarge()
        for (let at = 0; at < next.value.byteLength; at += 65536) {
          if (request.signal?.aborted) {
            scope.pendingBody = false
            turn(3)
            throw request.signal.reason
          }
          const reply = turn(1, next.value.subarray(at, at + 65536))
          if (reply?.flags !== bodyFlag.more) return reply
          state = reply.extra.subarray(4)
        }
      }
    } finally {
      release()
    }
  }

  // @end
  // @storage
  function send(id, family, call) {
    const scope = invocations.get(id)
    scope.native = { family, call, before: scope.before, after: scope.after }
    scope.before = scope.after = undefined
  }

  function acquire(id, call) {
    invocations.get(id).before = [
      (h) => {
        h.resource = call(h)
      },
    ]
  }
  // @end
  // @statements
  function statement(id, index, call) {
    ;(invocations.get(id).before ??= []).push((h) => {
      h.prepared[index] = call(h)
    })
  }

  function after(id, call) {
    invocations.get(id).after = call
  }
  // @end
  // @values
  // KV has no atomic length-limited arrayBuffer read. Keep the stream and
  // request at most the remaining budget, then one byte to distinguish EOF.
  async function boundedBinary(stream) {
    let reader
    try {
      reader = stream.getReader({ mode: "byob" })
    } catch (error) {
      if (!(error instanceof TypeError) || stream.locked) throw error
      return boundedBody(stream, false)
    }
    const chunks = []
    let length = 0,
      block = 8192
    try {
      for (;;) {
        const size = Math.min(block, bodyLimit - length || 1)
        const view = new Uint8Array(size)
        const { done, value } = reader.readAtLeast
          ? await reader.readAtLeast(size, view)
          : await reader.read(view)
        if (done) break
        length += value.byteLength
        if (length > bodyLimit) {
          await reader.cancel()
          return null
        }
        // Short reads must not pin a full backing store per fragment.
        if (value.byteLength) chunks.push(value.byteLength < size / 2 ? value.slice() : value)
        block = value.byteLength === size ? 256 * 1024 : 8192
      }
    } finally {
      reader.releaseLock()
    }
    return chunks.length > 1 ? { chunks, length } : (chunks[0] ?? empty)
  }

  // @storage
  // The invocation owns an ordered set of fixed calls. Never retain a Wasm
  // borrow or run any of the calls before the turn has been admitted.
  async function nativeExchange(scope, op, bytes, request) {
    const native = scope.native
    scope.native = undefined
    if (op.reject) return { code: op.reject }
    const env = scope.env
    if (!Object.hasOwn(env, op.binding)) return { code: 12 }
    if (!native) return { code: 13 }
    const facts = { tag: op.tag, binding: op.binding }
    let input
    try {
      const target = (() => {
        switch (native.family + ":" + op.binding) {
          /* BINDINGS */
        }
      })()
      if (!target) return { code: 13 }
      const key = op.key_json ? JSON.parse(op.key) : op.key
      const options = JSON.parse(op.options)
      const payload = op.payload_json ? JSON.parse(exactDecoder.decode(bytes)) : undefined
      if (op.upload) {
        if (
          op.mode & 1 &&
          !(op.mode >>> 8 ? scope.downloads.has(op.mode >>> 8) : scope.pendingBody)
        )
          return { code: 15 }
        input = uploadBody(scope, request, op.mode, bytes, op.exact_length, true)
      }
      const h = {
        resource: target,
        key,
        options,
        payload,
        body: input ?? bytes,
        id: op.resource_id,
      }
      // @end
      // @statements
      h.prepared = []
      h.values = (i) =>
        payload.statements[i].params.map((v) => (Array.isArray(v) ? Uint8Array.from(v) : v))
      // @end
      // @objects
      if (op.dates) {
        const condition = options.onlyIf,
          http = options.httpMetadata
        if (condition?.uploadedBefore != null)
          condition.uploadedBefore = new Date(condition.uploadedBefore)
        if (condition?.uploadedAfter != null)
          condition.uploadedAfter = new Date(condition.uploadedAfter)
        if (http?.cacheExpiry != null) http.cacheExpiry = new Date(http.cacheExpiry)
      }
      // @end
      // @storage
      for (const prepare of native.before ?? []) prepare(h)
      facts.dispatched = true
      let value = await native.call(h)
      // Keep Secrets Store values and rejection details out of JSON facts.
      if (native.family === "secret") {
        if (typeof value !== "string") return { code: 13 }
        if (value.length > 65536) return { code: 7 }
        const data = encoder.encode(value)
        if (data.length <= 65536) return { code: 0, bytes: data }
        data.fill(0)
        return { code: 7 }
      }
      facts.completed = true
      facts.present = value != null
      const encode = (v) =>
        JSON.stringify(v, (_, item) => {
          if (
            typeof item === "number" &&
            (!Number.isFinite(item) || (Number.isInteger(item) && !Number.isSafeInteger(item)))
          )
            facts.unsafe = true
          return item
        })
      // @end
      // @statements
      if (op.projection === "metadata") {
        const entries = op.single ? [value] : value
        const outcomes = encode(entries.map(({ success, error }) => ({ success, error })))
        if (encoder.encode(outcomes).length <= bodyLimit) facts.outcomes = outcomes
        const detail = encode(entries.map((row) => row.meta))
        facts.detail = encoder.encode(detail).length <= bodyLimit ? detail : "[]"
      }
      facts.bookmark = native.after?.(h)
      // @end
      // @objects
      // Workerd exposes these properties via prototype getters, not JSON.
      const attributes = (obj) => {
        const http = obj.httpMetadata
        return {
          key: obj.key,
          version: obj.version,
          size: obj.size,
          etag: obj.etag,
          httpEtag: obj.httpEtag,
          uploaded: obj.uploaded.getTime(),
          httpMetadata: http && {
            contentType: http.contentType,
            contentLanguage: http.contentLanguage,
            contentDisposition: http.contentDisposition,
            contentEncoding: http.contentEncoding,
            cacheControl: http.cacheControl,
            cacheExpiry: http.cacheExpiry?.getTime(),
          },
          customMetadata: obj.customMetadata,
          range: obj.range,
          storageClass: obj.storageClass,
          checksums: obj.checksums,
        }
      }
      if (value != null)
        switch (op.projection) {
          case "object":
            if (op.live && value.body) {
              facts.source = registerSource(scope, value.body)
              if (!tracing && op.tag === "get") scope.r2Source = facts.source
            }
            value = attributes(value)
            break
          case "page":
            value = {
              objects: value.objects.map(attributes),
              truncated: value.truncated,
              cursor: value.cursor,
              delimitedPrefixes: value.delimitedPrefixes,
            }
            break
          case "upload":
            value = { key: value.key, uploadId: value.uploadId }
            break
          case "receipt":
            value = { partNumber: value.partNumber, etag: value.etag }
            break
        }
      // @end
      // @storage
      let data
      if (op.read_body) {
        const stream = op.wrapped ? value.value : value
        facts.present = stream != null
        if (stream && op.live) facts.source = registerSource(scope, stream)
        let read = boundedBody
        // @values
        if (stream && !op.live && (op.tag === "get:bytes" || op.tag === "getWithMetadata:bytes")) {
          read = boundedBinary
        }
        // @storage
        data = facts.source ? empty : await read(stream, false)
        if (op.wrapped)
          facts.detail = encode({ metadata: value.metadata, cacheStatus: value.cacheStatus })
      } else {
        data =
          value === undefined
            ? empty
            : encoder.encode(encode(value instanceof Map ? [...value] : value))
      }
      facts.overflow = !data || data.length > bodyLimit
      return {
        code: 0,
        info: encoder.encode(JSON.stringify(facts)),
        bytes: facts.overflow ? empty : data,
      }
    } catch (error) {
      if (native?.family === "secret") return { code: 9 }
      facts.error_name = error?.name ?? ""
      // Keep diagnostic text inside the private decode turn. Bound both ends:
      // native errors can prefix an operation and suffix a status code.
      const message = String(error?.message ?? "")
      facts.message =
        message.length <= 65536 ? message : message.slice(0, 32768) + "…" + message.slice(-32768)
      facts.number = String(error?.code ?? "")
      return { code: 9, info: encoder.encode(JSON.stringify(facts)) }
    } finally {
      finishUpload(scope, request, input)
    }
  }
  // @end
  // @readers
  // Native readers and tee queues belong to this fetch only. No handle or
  // borrowed view of the Wasm heap crosses a read promise.
  function pressureNode() {
    return { bytes: 0, group: null, done: false, split: null }
  }

  function pressureLimitError() {
    const error = new RangeError("Stream source pressure limit")
    error.pressureLimit = true
    return error
  }

  function nodeDone(node) {
    if (!node || node.done) return true
    if (!node.split) return false
    const group = node.split.group
    return nodeDone(group.left) && nodeDone(group.right)
  }

  function refreshPressure(node) {
    const group = node?.group
    const source = group?.source
    if (!source) return
    const base = source.split?.base ?? 0
    const next = base + Math.max(group.left.bytes, group.right.bytes)
    if (next > source.bytes) {
      source.bytes = next
      refreshPressure(source)
    }
  }

  function chargePressure(node, bytes) {
    if (!node || !(bytes > 0)) return
    node.bytes += bytes
    refreshPressure(node)
  }

  function pressureBlocked(node) {
    if (!node || nodeDone(node)) return false
    const group = node.group
    if (!group) return false
    const other = group.left === node ? group.right : group.left
    if (other && !nodeDone(other) && node.bytes - other.bytes >= bodyLimit) return true
    // A nested branch can catch up to its sibling without advancing the root.
    return (
      group.source &&
      node.bytes + group.source.split.base >= group.source.bytes &&
      pressureBlocked(group.source)
    )
  }

  function splitPressureNodes(source) {
    const left = pressureNode(),
      right = pressureNode()
    const group = { left, right, source: source ?? null }
    left.group = group
    right.group = group
    if (source) source.split = { base: source.bytes, group }
    return [left, right]
  }

  function streamSlot(stream, consumed = 0, node = pressureNode(), inputNode = null) {
    return {
      stream,
      reader: null,
      byob: false,
      consumed,
      ended: false,
      split: false,
      node,
      inputNode,
    }
  }

  function markSlotEnded(slot) {
    slot.ended = true
    if (slot.node) slot.node.done = true
    if (slot.inputNode) slot.inputNode.done = true
  }

  function splitSource(slots, index = 0) {
    const source = slots[index]
    if (!source) return { code: 15 }
    if (source.stream.locked) return { code: 12 }
    if (slots.length >= 63) return { code: 7 }
    const [leftNode, rightNode] = splitPressureNodes(source.node)
    const [left, right] = source.stream.tee()
    source.split = true
    slots.push(
      streamSlot(left, source.consumed, leftNode),
      streamSlot(right, source.consumed, rightNode),
    )
    slots.at(-1).length = slots.at(-2).length = source.length
    return { code: 0 }
  }

  function activePeer(slots, current) {
    return slots.some((slot) => slot && slot !== current && !slot.split && !slot.ended)
  }

  function cancelSlot(slot, target, reason) {
    // The first tee cancellation may remain pending until its sibling ends.
    // Hand control back to Blood so the other branch can make progress.
    slot.cancellation = 5
    markSlotEnded(slot)
    slot.settled = target.cancel(reason).then(
      () => {
        slot.cancellation = 6
      },
      () => {
        slot.cancellation = 9
      },
    )
  }

  function retireStreams(slots) {
    if (!slots.length) return false
    for (const slot of slots) {
      if (!slot || slot.split) continue
      if (!slot.ended || slot.reader || (slot.settled && slot.cancellation === 5)) return false
    }
    slots.length = 0
    return true
  }

  async function settleRetiredStreams(scope) {
    const slots = scope.streams
    if (retireStreams(slots) || !slots.length) return
    if (!slots.every((slot) => !slot || slot.split || (slot.ended && !slot.reader))) return
    await Promise.all(slots.map((slot) => slot?.settled).filter(Boolean))
    retireStreams(slots)
  }

  function makeReaderStream(scope, request, flags, state, source, upload, inputNode = null) {
    const node = pressureNode()
    const stream = liveBody(request, flags, state, undefined, undefined, source, upload, {
      input: inputNode,
      output: node,
    })
    return { stream, node, inputNode }
  }

  function readerSlot(created) {
    return streamSlot(created.stream, 0, created.node, created.inputNode)
  }

  async function streamOperation(scope, op, bytes, request) {
    const slots = scope.streams
    const slot = slots[op.slot]
    const invalid = { code: 8 }
    const limit = { code: 7 }
    const ready = { code: 0 }
    try {
      if (op.kind === "limit") return limit
      if (op.kind === "open" || op.kind === "pair") {
        await settleRetiredStreams(scope)
        if (slots.length || op.mode === 16) return { code: 15 }
        if ([op.exact_length, op.second_length].some((n) => n != null && !Number.isSafeInteger(n)))
          return invalid
        if (!(op.mode & 41) || (op.mode & 8 && !HAS_PULL)) return invalid
        const id = op.mode >>> 8
        if (
          op.mode & 1 &&
          (id ? !scope.downloads.has(id) : !scope.pendingBody || request.body.locked)
        )
          return { code: 15 }
        const input = () => (op.mode & 1 ? takeSource(scope, request, op.mode) : null)
        const upload = id ? undefined : scope
        if (op.second === 64 || op.second === 65) {
          if (bytes.length > bodyLimit) return limit
          const source = makeReaderStream(scope, request, op.mode & ~4, bytes, input(), upload)
          slots.push(readerSlot(source))
          const split = splitSource(slots)
          if (split.code) return split
          const branch = op.second === 64 ? 1 : 2
          const original = slots[branch]
          const decoded = makeReaderStream(
            scope,
            request,
            3,
            empty,
            original.stream,
            undefined,
            original.node,
          )
          slots[branch] = readerSlot(decoded)
          slots[1].length = op.exact_length
          slots[2].length = op.second_length
          return ready
        }
        if (op.second) {
          if (op.second & 8 && !HAS_PULL) return invalid
          const n = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true)
          if (n > bodyLimit || bytes.length - 4 - n > bodyLimit) return limit
          const local = op.mode === 32 && op.second === 32
          if (!local && (!(op.mode & 1) || !(op.second & 1))) return invalid
          // Distinct transforms run downstream of the native tee. Buffered
          // branches were split in Blood and already have separate positions.
          let inputs = [],
            branchNodes = [null, null]
          if (!local) {
            const root = makeReaderStream(scope, request, 1, empty, input(), upload)
            branchNodes = splitPressureNodes(root.node)
            inputs = root.stream.tee()
            slots.push({ ...streamSlot(root.stream, 0, root.node), split: true })
          } else {
            slots.push(null)
          }
          const left = makeReaderStream(
            scope,
            request,
            op.mode & ~4,
            bytes.slice(4, 4 + n),
            inputs[0],
            undefined,
            branchNodes[0],
          )
          slots.push(readerSlot(left))
          const right = makeReaderStream(
            scope,
            request,
            op.second & ~4,
            bytes.slice(4 + n),
            inputs[1],
            undefined,
            branchNodes[1],
          )
          slots.push(readerSlot(right))
          slots[1].length = op.exact_length
          slots[2].length = op.second_length
          return ready
        }
        const source = makeReaderStream(scope, request, op.mode & ~4, bytes, input(), upload)
        slots.push(readerSlot(source))
        slots[0].length = op.exact_length
        if (op.kind !== "pair") return ready
        const split = splitSource(slots)
        if (!split.code) slots[2].length = op.second_length
        return split
      }
      if (!slot) return { code: 15 }
      const { stream, reader } = slot
      switch (op.kind) {
        case "tee":
          return splitSource(slots)
        case "split": {
          const first = slots.length
          const result = splitSource(slots, op.slot)
          return result.code ? result : { code: 11, bytes: encoder.encode(String(first)) }
        }
        case "status":
          return { code: stream.locked ? 3 : 4 }
        case "acquire":
        case "byob":
          if (stream.locked) return { code: 12 }
          slot.byob = op.kind === "byob"
          slot.reader = slot.byob ? stream.getReader({ mode: "byob" }) : stream.getReader()
          return ready
        case "release":
          if (!reader) return { code: 13 }
          reader.releaseLock()
          slot.reader = null
          return ready
        case "cancel":
        case "readerCancel":
          if (op.kind === "cancel" && stream.locked) return { code: 12 }
          if (op.kind === "readerCancel" && !reader) return { code: 13 }
          if (!slot.settled) cancelSlot(slot, reader ?? stream, op.reason)
          if (!activePeer(slots, slot)) {
            await Promise.all(slots.map((other) => other?.settled).filter(Boolean))
          }
          return { code: slot.cancellation }
        case "settled":
          return slot.settled ? { code: slot.cancellation } : invalid
        case "read":
        case "into": {
          if (!reader) return { code: 13 }
          if (slot.byob !== (op.kind === "into")) return invalid
          if (slot.byob && (!bytes?.length || !op.mode || op.mode > bytes.length)) return invalid
          // Backpressure is measured in source bytes at each live tee, before
          // downstream transforms can expand or drop data.
          if (pressureBlocked(slot.node) || pressureBlocked(slot.inputNode)) return limit
          let result
          try {
            result = !slot.byob
              ? await reader.read()
              : op.mode === 1
                ? await reader.read(bytes)
                : await reader.readAtLeast(op.mode, bytes)
          } catch (error) {
            // A rejected read is terminal. A failed branch must not keep its
            // sibling under pressure or prevent retirement after release.
            markSlotEnded(slot)
            if (error?.pressureLimit) return limit
            throw error
          }
          const { done, value } = result
          if (done) {
            markSlotEnded(slot)
            if (!activePeer(slots, slot)) {
              await Promise.all(slots.map((other) => other?.settled).filter(Boolean))
            }
            return { code: slot.length != null && slot.consumed !== slot.length ? 9 : 2 }
          }
          slot.consumed += value.byteLength
          if (slot.length != null && slot.consumed > slot.length) {
            cancelSlot(slot, reader, "Declared length exceeded")
            return { code: 9 }
          }
          chargePressure(slot.node, value.byteLength)
          if (value.byteLength > bodyLimit) {
            cancelSlot(slot, reader, "SDK chunk limit")
            return limit
          }
          return { code: 1, bytes: value }
        }
        default:
          return invalid
      }
    } catch (error) {
      if (error?.pressureLimit) return limit
      return { code: request.signal?.aborted ? 10 : 9 }
    }
  }

  function closeStreams(scope) {
    scope.discarding = true
    for (const slot of scope.streams) {
      if (!slot) continue
      if (!slot.ended && (slot.reader || !slot.stream.locked)) {
        cancelSlot(slot, slot.reader ?? slot.stream, "Invocation finished")
      }
      slot.reader?.releaseLock()
      slot.reader = null
      if (slot.settled) scope.ctx.waitUntil(slot.settled)
    }
  }

  // @end
  // @producers
  async function enqueue(env, op) {
    if (op.error) return { code: op.error }
    try {
      if (!Object.hasOwn(env, op.binding)) return { code: 12 }
      const queue = (() => {
        switch ("queue:" + op.binding) {
          /* QUEUES */
        }
      })()
      if (!queue || typeof queue.sendBatch !== "function") return { code: 13 }
      const messages = []
      for (const { body, json, bytes, delay } of op.messages) {
        if (delay != null && (!Number.isInteger(delay) || delay < 0 || delay > 86400))
          return { code: 8 }
        let value, contentType
        if (bytes != null) {
          if (
            !Array.isArray(bytes) ||
            bytes.length > 128000 ||
            !bytes.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
          )
            return { code: 8 }
          value = Uint8Array.from(bytes)
          contentType = "bytes"
        } else if (json) {
          if (typeof body !== "string" || body.length > 131072) return { code: 8 }
          value = JSON.parse(body)
          contentType = "json"
        } else {
          if (typeof body !== "string" || body.length > 131072) return { code: 8 }
          value = body
          contentType = "text"
        }
        messages.push({
          body: value,
          contentType,
          ...(delay == null ? {} : { delaySeconds: delay }),
        })
      }
      if (op.batch)
        await queue.sendBatch(messages, op.delay == null ? {} : { delaySeconds: op.delay })
      else {
        const { body, ...options } = messages[0]
        await queue.send(body, options)
      }
      return { code: 0 }
    } catch {
      return { code: 9 }
    }
  }

  async function queueMetrics(env, op) {
    if (op.error) return { code: op.error }
    try {
      if (!Object.hasOwn(env, op.binding)) return { code: 12 }
      const queue = (() => {
        switch ("queue:" + op.binding) {
          /* QUEUES */
        }
      })()
      if (!queue || typeof queue.sendBatch !== "function") return { code: 13 }
      if (typeof queue.metrics !== "function") return { code: 13 }
      const raw = await queue.metrics()
      if (!raw || typeof raw !== "object") return { code: 8 }
      const { backlogCount, backlogBytes, oldestMessageTimestamp } = raw
      if (!Number.isSafeInteger(backlogCount) || backlogCount < 0) return { code: 8 }
      if (!Number.isSafeInteger(backlogBytes) || backlogBytes < 0) return { code: 8 }
      let oldest = null
      if (oldestMessageTimestamp != null) {
        let millis
        if (oldestMessageTimestamp instanceof Date) millis = oldestMessageTimestamp.getTime()
        else if (typeof oldestMessageTimestamp === "number") millis = oldestMessageTimestamp
        else return { code: 8 }
        if (!Number.isSafeInteger(millis) || millis < 0) return { code: 8 }
        // The native runtimes use 0 or undefined when the queue has no oldest message.
        if (millis !== 0) oldest = millis
      }
      return {
        code: 0,
        info: encoder.encode(
          JSON.stringify({
            backlog_count: backlogCount,
            backlog_bytes: backlogBytes,
            oldest_message_timestamp_ms: oldest,
          }),
        ),
      }
    } catch {
      return { code: 9 }
    }
  }
  // @rpc_client
  function disposeRpc(target) {
    try {
      target?.[Symbol.dispose]?.()
    } catch {
      /* Cleanup must visit all targets. */
    }
  }

  async function rpcOperation(scope, op) {
    const env = scope.env
    const targets = (scope.rpcTargets ??= new Map())
    async function invoke(service, input, output, call) {
      if (!service) return { code: 12 }
      let argument
      try {
        argument = JSON.parse(op.argument)
      } catch {
        return { code: 8 }
      }
      if (!rpcShape(input, argument)) return { code: 8 }
      const value = await call(service, argument)
      if (
        output === "capability" &&
        typeof value?.call === "function" &&
        typeof value[Symbol.dispose] === "function"
      ) {
        const token = crypto.randomUUID()
        targets.set(token, value)
        return { code: 4, info: encoder.encode(token) }
      }
      if (!rpcShape(output, value)) {
        disposeRpc(value)
        return { code: 8 }
      }
      return {
        code: output === "str" ? 1 : output === "i32" ? 2 : 3,
        info: encoder.encode(String(value)),
      }
    }
    try {
      if (op.kind === "limit") return { code: 7 }
      if (op.kind === "expired") return { code: 15 }
      if (op.kind === "call" || op.kind === "dispose") {
        const target = targets.get(op.token)
        if (!target) return { code: 15 }
        if (op.kind === "call")
          return await invoke(target, "str", "str", (stub, arg) => stub.call(arg))
        targets.delete(op.token)
        target[Symbol.dispose]()
        return { code: 5 }
      }
      if (op.kind !== "invoke" || !Object.hasOwn(env, op.binding)) return { code: 12 }
      switch (JSON.stringify([op.binding, op.method])) {
        /* RPC_CLIENT */
        default:
          return { code: 8 }
      }
    } catch {
      // Do not expose exceptions from the remote Worker to the HTTP caller.
      return { code: 9 }
    }
  }
  // @ai
  const aiChatModel = "@cf/meta/llama-3.1-8b-instruct"
  const aiEmbeddingModel = "@cf/baai/bge-base-en-v1.5"
  const aiEmbeddingDimensions = 768
  const aiTimeoutError = Symbol("ai-timeout")

  function aiByteLength(text) {
    try {
      return encoder.encode(text).length
    } catch {
      return Infinity
    }
  }

  function aiFiniteVector(value, dimensions) {
    if (!Array.isArray(value) || value.length !== dimensions) return false
    for (let i = 0; i < value.length; i++) {
      const item = value[i]
      if (typeof item !== "number" || !Number.isFinite(item)) return false
    }
    return true
  }

  function aiMetadataValid(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) return false
    const keys = Object.keys(value)
    if (keys.length === 0 || keys.length > 32) return false
    for (const key of keys) {
      if (key.length === 0 || aiByteLength(key) > 128) return false
      const item = value[key]
      if (typeof item === "string") {
        if (aiByteLength(item) > 1024) return false
      } else if (typeof item === "boolean") {
        continue
      } else if (typeof item === "number") {
        if (!Number.isFinite(item)) return false
      } else if (Array.isArray(item)) {
        if (item.length > 16) return false
        for (const element of item) {
          if (typeof element !== "string" || aiByteLength(element) > 1024) return false
        }
      } else {
        return false
      }
    }
    return true
  }

  function aiResult(payload) {
    let bytes
    try {
      bytes = encoder.encode(JSON.stringify(payload))
    } catch {
      return { code: 8 }
    }
    return bytes.length <= bodyLimit ? { code: 0, bytes } : { code: 7 }
  }

  async function aiOperation(scope, op) {
    if (!op || typeof op !== "object") return { code: 8 }
    if (op.error) return { code: op.error }
    if (!Number.isInteger(op.timeout_ms) || op.timeout_ms < 1 || op.timeout_ms > 30000)
      return { code: 8 }
    const family = op.family
    const kind = op.op
    if (!(
      (family === "ai" && kind === "run") ||
      (family === "vectorize" && (kind === "upsert" || kind === "query" || kind === "delete"))
    ))
      return { code: 8 }
    if (typeof op.binding !== "string") return { code: 8 }
    const env = scope.env
    let target
    try {
      if (!Object.hasOwn(env, op.binding)) return { code: 12 }
      target = (() => {
        switch (family + ":" + op.binding) {
          /* AI */
          /* VECTORIZE */
          default:
            return undefined
        }
      })()
    } catch {
      return { code: 9 }
    }
    if (!target) return { code: 13 }

    let controller
    let call
    try {
      if (family === "ai") {
        if (op.model === aiChatModel) {
          controller = new AbortController()
          const messages = op.messages.map(({ role, content }) => ({ role, content }))
          call = async () =>
            await target.run(aiChatModel, { messages }, { signal: controller.signal })
        } else if (op.model === aiEmbeddingModel) {
          controller = new AbortController()
          call = async () =>
            await target.run(aiEmbeddingModel, { text: op.texts }, { signal: controller.signal })
        } else {
          return { code: 8 }
        }
      } else if (kind === "upsert") {
        const vectors = op.vectors.map((vector) => {
          const entry = { id: vector.id, values: vector.values }
          if (vector.namespace) entry.namespace = vector.namespace
          if (vector.metadata) entry.metadata = JSON.parse(vector.metadata)
          return entry
        })
        call = async () => await target.upsert(vectors)
      } else if (kind === "query") {
        const options = {
          topK: op.top_k,
          returnValues: op.return_values,
          returnMetadata: op.return_metadata,
        }
        if (op.namespace) options.namespace = op.namespace
        if (op.filter) options.filter = JSON.parse(op.filter)
        call = async () => await target.query(op.vector, options)
      } else if (kind === "delete") {
        call = async () => await target.deleteByIds(op.ids)
      } else {
        return { code: 8 }
      }
    } catch {
      return { code: 8 }
    }

    let timer
    let expired = false
    let result
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          expired = true
          try {
            controller?.abort()
          } catch {}
          reject(aiTimeoutError)
        }, op.timeout_ms)
      })
      result = await Promise.race([call(), deadline])
    } catch {
      return { code: expired ? 11 : 9 }
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }

    try {
      if (family === "ai") {
        if (op.model === aiChatModel) {
          if (!result || typeof result !== "object" || typeof result.response !== "string")
            return { code: 8 }
          if (aiByteLength(result.response) > 32768) return { code: 7 }
          return aiResult({ kind: "text", text: result.response })
        }
        if (!result || typeof result !== "object" || !Array.isArray(result.data)) return { code: 8 }
        if (result.data.length !== op.texts.length) return { code: 8 }
        if (result.shape !== undefined) {
          if (
            !Array.isArray(result.shape) ||
            result.shape.length !== 2 ||
            result.shape[0] !== result.data.length ||
            result.shape[1] !== aiEmbeddingDimensions
          )
            return { code: 8 }
        }
        if (result.pooling !== undefined && !["mean", "cls"].includes(result.pooling))
          return { code: 8 }
        const embeddings = []
        for (const vector of result.data) {
          if (!aiFiniteVector(vector, aiEmbeddingDimensions)) return { code: 8 }
          embeddings.push(Array.from(vector))
        }
        return aiResult({ kind: "embeddings", embeddings })
      }
      if (kind === "upsert" || kind === "delete") {
        if (
          !result ||
          typeof result !== "object" ||
          typeof result.mutationId !== "string" ||
          result.mutationId.length === 0 ||
          aiByteLength(result.mutationId) > 256
        )
          return { code: 8 }
        return aiResult({ kind: "mutation", mutation_id: result.mutationId })
      }
      if (
        !result ||
        typeof result !== "object" ||
        !Array.isArray(result.matches) ||
        !Number.isSafeInteger(result.count) ||
        result.count !== result.matches.length ||
        result.count > op.top_k
      )
        return { code: 8 }
      const matches = []
      for (const match of result.matches) {
        if (
          !match ||
          typeof match !== "object" ||
          typeof match.id !== "string" ||
          !match.id ||
          aiByteLength(match.id) > 64 ||
          typeof match.score !== "number" ||
          !Number.isFinite(match.score)
        )
          return { code: 8 }
        const output = { id: match.id, score: match.score }
        if (match.namespace !== undefined) {
          if (typeof match.namespace !== "string" || aiByteLength(match.namespace) > 64)
            return { code: 8 }
          output.namespace = match.namespace
        }
        if (match.metadata !== undefined) {
          if (!aiMetadataValid(match.metadata)) return { code: 8 }
          const metadata = JSON.stringify(match.metadata)
          if (typeof metadata !== "string") return { code: 8 }
          if (aiByteLength(metadata) > 10240) return { code: 7 }
          output.metadata = metadata
        }
        if (match.values !== undefined) {
          if (!aiFiniteVector(match.values, op.vector.length)) return { code: 8 }
          output.values = Array.from(match.values)
        } else if (op.return_values) {
          return { code: 8 }
        }
        matches.push(output)
      }
      return aiResult({ kind: "query", count: result.count, matches })
    } catch {
      return { code: 8 }
    }
  }
  // @end
  // @steps
  async function rateLimitOperation(scope, op) {
    if (op.error) return { code: op.error }
    const env = scope.env
    let target
    try {
      if (!Object.hasOwn(env, op.binding)) return { code: 12 }
      target = (() => {
        switch ("ratelimit:" + op.binding) {
          /* RATE_LIMIT */
        }
      })()
    } catch {
      return { code: 9 }
    }
    if (!target) return { code: 13 }
    try {
      const outcome = await target.limit({ key: op.key, delta: op.delta })
      if (outcome && typeof outcome.success === "boolean") return { code: outcome.success ? 0 : 1 }
      return { code: 8 }
    } catch {
      return { code: 9 }
    }
  }
  // @send_email
  async function sendEmail(scope, op) {
    if (op.error) return { code: op.error }
    if (scope.mailAttempted) return { code: 43 }
    const env = scope.env
    let target
    let send
    try {
      const selected = (() => {
        switch ("send_email:" + op.binding) {
          /* SEND_MAIL */
          default:
            return { code: Object.hasOwn(env, op.binding) ? 13 : 12 }
        }
      })()
      if (selected.code) return selected
      target = selected.target
      // Queues also expose send(). Reject an incorrectly wired Queue before
      // handing it any message fields, and read the send method only once.
      if (typeof target?.sendBatch === "function") return { code: 13 }
      send = target?.send
      if (typeof send !== "function") return { code: 13 }
    } catch {
      return { code: 9 }
    }

    // Reserve the only attempt before calling the host. A rejection or
    // malformed receipt cannot tell us whether the service accepted it.
    scope.mailAttempted = true
    try {
      const { from, to, subject, text } = op
      const receipt = await send.call(target, { from, to, subject, text })
      const id = receipt?.messageId
      return { code: typeof id === "string" && id.length > 0 ? 0 : 42 }
    } catch (error) {
      // Only a closed set of codes crosses the boundary. Even reading
      // `code` on an arbitrary rejection can throw.
      try {
        switch (error?.code) {
          case "E_RECIPIENT_NOT_ALLOWED":
          case "E_RECIPIENT_PLAN_RESTRICTED":
          case "E_RECIPIENT_SUPPRESSED":
            return { code: 40 }
          case "E_SENDER_NOT_VERIFIED":
            return { code: 41 }
          case "E_SENDER_DOMAIN_NOT_AVAILABLE":
          case "E_SENDER_DOMAIN_NOT_CONFIGURED":
            return { code: 44 }
          case "E_EMAIL_SENDING_NOT_READY":
          case "E_INTERNAL_SERVER_ERROR":
          case "E_ACCOUNT_SUSPENDED":
            return { code: 9 }
          case "E_CONTENT_TOO_LARGE":
          case "E_RATE_LIMIT_EXCEEDED":
          case "E_DAILY_LIMIT_EXCEEDED":
            return { code: 7 }
          case "E_VALIDATION_ERROR":
          case "E_FIELD_MISSING":
            return { code: 8 }
        }
      } catch {
        return { code: 42 }
      }
      return { code: 42 }
    }
  }
  // @workflow
  async function workflowOperation(scope, op) {
    if (op.error) return { code: op.error }
    const env = scope.env
    let target
    try {
      const selected = (() => {
        switch ("workflow:" + op.binding) {
          /* WORKFLOWS */
          default:
            return { code: Object.hasOwn(env, op.binding) ? 13 : 12 }
        }
      })()
      if (selected.code) return selected
      target = selected.target
    } catch {
      return { code: 9 }
    }
    const failure = (error) => {
      try {
        const message = typeof error?.message === "string" ? error.message : ""
        if (message.includes("instance.invalid_id") || message.includes("(body)")) return 8
        if (message.includes("instance.already_exists")) return 17
        if (message.includes("instance.not_found")) return 16
        if (
          message.includes("instance.cannot_terminate") ||
          message.includes("instance.cannot_restart")
        )
          return 18
      } catch {
        return 9
      }
      return 9
    }
    try {
      if (op.kind === "create") {
        let params
        try {
          params = JSON.parse(op.params)
        } catch {
          return { code: 8 }
        }
        const options = { params }
        if (op.id) options.id = op.id
        const handle = await target.create(options)
        const id = handle?.id
        if (typeof id !== "string" || !id || id.length > 100) return { code: 9 }
        const info = encoder.encode(JSON.stringify({ binding: op.binding, id }))
        if (info.length > 1048576) return { code: 7 }
        return { code: 0, info }
      }
      if (op.kind === "get") {
        const handle = await target.get(op.id)
        const id = handle?.id
        if (typeof id !== "string" || !id || id.length > 100) return { code: 9 }
        const info = encoder.encode(JSON.stringify({ binding: op.binding, id }))
        if (info.length > 1048576) return { code: 7 }
        return { code: 1, info }
      }
      if (op.kind === "status") {
        const handle = await target.get(op.id)
        const status = await handle.status()
        if (!status || typeof status !== "object" || typeof status.status !== "string")
          return { code: 9 }
        const states = new Set([
          "queued",
          "running",
          "paused",
          "errored",
          "terminated",
          "complete",
          "waiting",
          "waitingForPause",
          "rollingBack",
          "unknown",
        ])
        if (!states.has(status.status)) return { code: 9 }
        const boundedText = (value, max) => {
          if (typeof value !== "string") return ""
          if (encoder.encode(value).length <= max) return value
          let end = Math.min(value.length, max)
          while (end > 0 && encoder.encode(value.slice(0, end)).length > max) end--
          return value.slice(0, end)
        }
        let errorName = ""
        let errorMessage = ""
        if (status.error && typeof status.error === "object") {
          errorName = boundedText(status.error.name, 1024)
          errorMessage = boundedText(status.error.message, 1024)
        }
        let output = null
        if (status.output !== undefined && status.output !== null) {
          try {
            output = JSON.stringify(status.output)
          } catch {
            return { code: 9 }
          }
          if (typeof output !== "string" || encoder.encode(output).length > 65536)
            return { code: 7 }
        }
        const info = encoder.encode(
          JSON.stringify({
            state: status.status,
            error_name: errorName,
            error_message: errorMessage,
            output_json: output,
          }),
        )
        if (info.length > 1048576) return { code: 7 }
        return { code: 2, info }
      }
      if (op.kind === "cancel") {
        const handle = await target.get(op.id)
        await handle.terminate()
        return { code: 3 }
      }
      if (op.kind === "restart") {
        const handle = await target.get(op.id)
        if (op.from_name) {
          const from = {
            name: op.from_name,
            count: Number.isInteger(op.from_count) && op.from_count > 0 ? op.from_count : 1,
          }
          if (op.from_kind) from.type = op.from_kind
          await handle.restart({ from })
        } else {
          await handle.restart()
        }
        return { code: 4 }
      }
      return { code: 8 }
    } catch (error) {
      return { code: failure(error) }
    }
  }
  // @end
  // @steps
  async function operation(scope, op, bytes, request, family) {
    switch (family) {
      // @rpc_client
      case stepFlag.rpc:
        return rpcOperation(scope, op)
      // @forward
      case stepFlag.email:
        return forwardEmail(scope, op)
      // @send_email
      case stepFlag.sendEmail:
        return sendEmail(scope, op)
      // @ai
      case stepFlag.ai:
        return aiOperation(scope, op)
      // @workflow
      case stepFlag.workflow:
        return workflowOperation(scope, op)
      // @end
      // @producers
      case stepFlag.queueMetrics:
        return queueMetrics(scope.env, op)
      case stepFlag.queue:
        return enqueue(scope.env, op)
      // @readers
      case stepFlag.stream:
        return streamOperation(scope, op, bytes, request)
      // @steps
      case stepFlag.rateLimit:
        return rateLimitOperation(scope, op)
      case stepFlag.fetch:
        return outbound(op, bytes, scope, request)
      case stepFlag.cache:
        return cacheOperation(op, bytes, scope, request)
      // @storage
      default:
        return nativeExchange(scope, op, bytes, request)
      // @steps
    }
  }

  async function runSteps(reply, invocation, request, scope, metadata, resumeCall = null) {
    const headOnly = request.method === "HEAD"
    let turn = 0,
      reads = 0
    while (reply && isStep(reply.flags)) {
      const packet = reply.extra
      const n = new DataView(packet.buffer, packet.byteOffset, packet.byteLength).getUint32(0, true)
      const state = packet.subarray(4, 4 + n)
      const command = packet.subarray(4 + n)
      const family = reply.flags
      const admission = callWasm(wasm.worker_admit, family, turn, reads)
      // Blood bounds queue bodies, mail and rate keys before JSON escaping.
      // Each UTF-8 byte can expand to six bytes in a JSON string.
      const limit =
        family === stepFlag.sendEmail
          ? 6 * (65536 + 4 * 256) + 256
          : family === stepFlag.ai
            ? 4 * 1024 * 1024
            : family === stepFlag.queue
              ? 2 * 1024 * 1024
              : family === stepFlag.rateLimit
                ? 6 * 65536 + 2048
                : metadataLimit
      const op = command.length > limit ? null : JSON.parse(decoder.decode(command))
      // State cannot retain a stream. Release an ignored GET before starting
      // another resource operation, so idle bodies cannot exhaust connections.
      discardDownloads(scope, op?.mode >>> 8)
      if (reply.flags === stepFlag.store) {
        if (scope.kind) throw new TypeError("StoreAndReply requires Fetch")
        if (!op?.response) {
          return {
            flags: 0,
            body: headOnly
              ? null
              : encoder.encode("Store requires an unused buffered response within SDK limits"),
            extra: encoder.encode('{"status":500}'),
          }
        }
        if (!admission) await operation(scope, op, reply.body, request, stepFlag.cache)
        return {
          flags: 0,
          body: headOnly ? null : reply.body,
          extra: encoder.encode(JSON.stringify(op.response)),
        }
      }
      if (family === stepFlag.stream) reads++
      else turn++
      if (admission === 2) throw new RangeError("Continuation ignored the operation limit")
      const {
        code,
        info = empty,
        bytes = empty,
      } = admission || !op
        ? { code: cacheCode.limit }
        : await operation(scope, op, reply.body, request, family)
      scope.native = scope.before = scope.after = scope.cacheCall = scope.openCache = undefined
      reply = inScope(invocation, scope, () =>
        exchange(
          state,
          info,
          bytes,
          (a, b, c, out, d) =>
            (resumeCall ?? wasm.worker_resume)(
              a,
              state.length,
              b,
              info.length,
              c,
              bytes.length,
              d,
              metadata.length,
              code,
              family,
              invocation,
              headOnly,
              out,
              out + 4,
              out + 8,
            ),
          metadata,
          empty,
          family === stepFlag.secret,
        ),
      )
    }
    return reply
  }

  // @tail_stream
  function frameInput({ invocationId, sequence, timestamp, event }) {
    const field = (value) => {
      if (typeof value !== "string" || !value.length || value.length > 256)
        throw new TypeError("Invalid Tail field")
      return value
    }
    if (!Number.isSafeInteger(sequence) || sequence < 0)
      throw new TypeError("Invalid Tail sequence")
    const kind = field(event.type)
    return encoder.encode(
      JSON.stringify({
        invocation_id: field(invocationId),
        sequence,
        timestamp: timestamp.getTime(),
        kind,
        source: kind === "onset" ? field(event.info.type) : null,
        outcome: kind === "outcome" ? field(event.outcome) : null,
        level: kind === "log" ? field(event.level) : null,
      }),
    )
  }
  // @tail
  function tailInput(events) {
    // Bound work before encoding, including for sparse arrays and escaped text.
    const limit = 64 * 1024
    let remaining = limit
    let entries = 2048
    function check(valid) {
      if (!valid) throw new TypeError()
    }
    function list(values, max, convert) {
      check(Array.isArray(values))
      const count = values.length
      check(count <= max && count <= entries)
      entries -= count
      const result = []
      for (let i = 0; i < count; i++) result.push(convert(values[i]))
      return result
    }
    function text(value) {
      check(
        typeof value === "string" && value.length <= remaining && !/[\uD800-\uDFFF]/u.test(value),
      )
      remaining -= value.length
      return value
    }
    function timestamp(value) {
      check(Number.isSafeInteger(value))
      return value
    }
    function argument(value) {
      // Never invoke producer-defined toJSON / toString or walk nested values.
      if (typeof value === "string") return text(value)
      if (value === null || typeof value === "boolean" || typeof value === "number") {
        return text(String(value))
      }
      return text("[omitted]")
    }
    function log(item) {
      return {
        timestamp: timestamp(item.timestamp),
        level: text(item.level),
        message: list(item.message, 64, argument),
      }
    }
    function exception(item) {
      return {
        timestamp: timestamp(item.timestamp),
        name: text(item.name),
        message: text(item.message),
      }
    }
    function event(item) {
      const { scriptName, eventTimestamp, event, truncated = false } = item
      const method = event?.request?.method
      const status = event?.response?.status
      check(status == null || (Number.isInteger(status) && status >= 100 && status <= 599))
      check(typeof truncated === "boolean")
      return {
        script_name: scriptName == null ? null : text(scriptName),
        event_timestamp: eventTimestamp == null ? null : timestamp(eventTimestamp),
        outcome: text(item.outcome),
        method: method == null ? null : text(method),
        status: status ?? null,
        truncated,
        logs: list(item.logs, 256, log),
        exceptions: list(item.exceptions, 256, exception),
      }
    }
    try {
      const input = encoder.encode(JSON.stringify({ events: list(events, 16, event) }))
      check(input.length <= limit)
      return input
    } catch {
      // A runtime accessor can throw with producer data in its error message.
      throw new TypeError("Invalid or oversized tail batch")
    }
  }
  // @email
  function emailInput(message, scope) {
    const { from, to, rawSize: raw_size } = message
    if (!Number.isSafeInteger(raw_size) || raw_size < 0 || raw_size > 25 * 1024 * 1024) {
      throw new RangeError("Invalid email size")
    }
    const headers = []
    let size = encoder.encode(from).length + encoder.encode(to).length
    for (const [name, value] of message.headers) {
      size += encoder.encode(name).length + encoder.encode(value).length
      if (size > 65536 || headers.length >= 512) throw new Error("Email headers exceed SDK limits")
      headers.push([name, value])
    }
    if (size > 65536) throw new Error("Email envelope exceeds SDK limits")
    // Keep the native single-use MIME stream out of the JSON packet. The
    // regular download registry transfers ownership once or cancels at exit.
    const source = scope.nextSource++
    scope.downloads.set(source, message.raw)
    return encoder.encode(
      JSON.stringify({
        from,
        to,
        headers,
        raw_size,
        source,
        can_be_forwarded: message.canBeForwarded ?? null,
      }),
    )
  }

  function rejectEmail(scope, reason) {
    if (scope?.kind !== "email") return 15
    if (scope.emailHandled) return 16
    if (!/^[\x20-\x7e]{1,256}$/.test(reason) || !reason.trim()) return 8
    try {
      scope.trigger.setReject(reason)
      scope.emailHandled = true
      return 0
    } catch {
      return 9
    }
  }

  async function forwardEmail(scope, op) {
    if (scope?.kind !== "email") return { code: 15 }
    if (scope.emailHandled) return { code: 16 }
    if (op.error) return { code: op.error }
    if (
      typeof op.to !== "string" ||
      op.to.length > 254 ||
      /[^\x21-\x7e]|[,;<>]/.test(op.to) ||
      !/^[^@]+@[^@]+$/.test(op.to)
    )
      return { code: 8 }
    try {
      if (scope.trigger.canBeForwarded === false) return { code: 9 }
      await scope.trigger.forward(op.to)
      scope.emailHandled = true
      return { code: 0 }
    } catch {
      return { code: 9 }
    }
  }
  // @consumer
  function queueInput(batch) {
    if (!batch.messages.length || batch.messages.length > 100)
      throw new RangeError("Invalid Queue batch")
    let remaining = 4 * 1024 * 1024
    // Structured clones may contain cycles, shared subtrees, sparse arrays or
    // non-JSON values. Validate before stringify can expand a shared graph.
    function jsonBody(value) {
      let budget = 131072
      const seen = new WeakSet()
      function check(item, depth) {
        if (--budget < 0 || depth > 64) throw new RangeError("Queue JSON exceeds SDK limits")
        if (typeof item === "string") {
          budget -= item.length
          if (budget < -1) throw new RangeError("Queue body exceeds 128 KiB")
          return
        }
        if (item === null || typeof item === "boolean" || Number.isFinite(item)) return
        if (typeof item !== "object" || seen.has(item)) throw new TypeError("Expected a JSON tree")
        seen.add(item)
        if (Array.isArray(item)) {
          if (item.length > budget) throw new RangeError("Queue array exceeds SDK limits")
          for (const child of item) check(child, depth + 1)
        } else {
          const proto = Object.getPrototypeOf(item)
          if (proto !== Object.prototype && proto !== null)
            throw new TypeError("Expected a JSON object")
          for (const key in item) {
            if (!Object.hasOwn(item, key)) continue
            budget -= key.length
            check(item[key], depth + 1)
          }
        }
      }
      check(value, 0)
      return JSON.stringify(value)
    }
    const messages = batch.messages.map(({ id, timestamp, attempts, body }) => {
      if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
        const view =
          body instanceof ArrayBuffer
            ? new Uint8Array(body)
            : new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
        if (view.byteLength > 131072) throw new RangeError("Queue body exceeds 128 KiB")
        const message = {
          id,
          timestamp: timestamp.getTime(),
          attempts,
          body: "",
          is_text: false,
          is_binary: true,
          bytes: Array.from(view),
        }
        remaining -= encoder.encode(JSON.stringify(message)).length
        if (remaining < 0) throw new RangeError("Queue batch exceeds 4 MiB")
        return message
      }
      const is_text = typeof body === "string"
      const text = is_text ? body : jsonBody(body)
      if (text.length > 131072 || encoder.encode(text).length > 131072)
        throw new RangeError("Queue body exceeds 128 KiB")
      const message = { id, timestamp: timestamp.getTime(), attempts, body: text, is_text }
      remaining -= encoder.encode(JSON.stringify(message)).length
      if (remaining < 0) throw new RangeError("Queue batch exceeds 4 MiB")
      return message
    })
    return encoder.encode(JSON.stringify({ queue: batch.queue, messages }))
  }
  // @events
  function deliver(kind, trigger, env, ctx) {
    return instrument(ctx, `blood.${kind}`, () => runEvent(kind, trigger, env, ctx))
  }

  async function runEvent(kind, trigger, env, ctx) {
    const invocation = nextInvocation++
    const scope = invocationScope(invocation, env, ctx, null)
    scope.kind = kind
    scope.trigger = trigger
    try {
      const metadata = contextPacket(ctx)
      let input, start
      switch (kind) {
        // @tail
        case "tail":
          input = tailInput(trigger)
          start = wasm.worker_tail
          break
        case "trace":
          input = tailInput(trigger)
          start = wasm.worker_trace
          break
        // @tail_stream
        case "tail_stream":
          input = frameInput(trigger)
          start = wasm.worker_tail_stream
          break
        // @test
        case "test":
          input = encoder.encode("{}")
          start = wasm.worker_test
          break
        // @consumer
        case "queue":
          input = queueInput(trigger)
          start = wasm.worker_queue
          break
        // @email
        case "email":
          input = emailInput(trigger, scope)
          start = wasm.worker_email
          break
        // @scheduled
        case "scheduled":
          input = encoder.encode(
            JSON.stringify({ scheduled_time: trigger.scheduledTime, cron: trigger.cron }),
          )
          start = wasm.worker_scheduled
          break
        // @events
        default:
          throw new TypeError("Unknown event")
      }
      let reply = inScope(invocation, scope, () =>
        exchange(
          input,
          empty,
          empty,
          (a, b, c, out, d) =>
            start(a, input.length, d, metadata.length, invocation, out, out + 4, out + 8),
          metadata,
        ),
      )
      input = undefined
      if (isStep(reply?.flags)) {
        // A non-HTTP event has no request body, method or abort signal.
        reply = await runSteps(reply, invocation, { body: null }, scope, metadata)
      }
      if (reply?.flags !== 23) throw new Error(`Blood ${kind} handler failed`)
    } finally {
      try {
        releaseSources(scope)
      } finally {
        closeResources(scope)
      }
    }
  }
  // @end
  // @durable
  function queueObject(instance, task) {
    const previous = instance.queue ?? Promise.resolve()
    const result = previous.then(task, task)
    instance.queue = result.then(
      () => {},
      () => {},
    )
    return result
  }

  async function applyAlarmIntent(ctx, intent) {
    if (
      !ctx?.storage ||
      typeof ctx.storage.setAlarm !== "function" ||
      typeof ctx.storage.deleteAlarm !== "function"
    ) {
      throw new TypeError("Durable Object alarm storage unavailable")
    }
    if (intent.kind === "set") await ctx.storage.setAlarm(intent.at)
    else await ctx.storage.deleteAlarm()
  }

  async function objectTurn(request, env, ctx, instance) {
    // @hibernation
    if (isUpgrade(request)) return upgrade(request, env, ctx, instance.id)
    // @durable
    const invocation = nextInvocation++
    const scope = invocationScope(invocation, env, ctx, request)
    scope.objectTurn = true
    try {
      const head = requestHead(request)
      const cf = encoder.encode(request.cf == null ? "" : JSON.stringify(request.cf))
      if (head.length + cf.length > metadataLimit) return new Response(null, { status: 431 })
      const result = await bufferRequest(request, scope, bodyLimit, (body) => {
        // Read after any async body buffering and after earlier serialized turns.
        const previous = instance.state
        const reply = inScope(invocation, scope, () =>
          exchange(
            head,
            body,
            cf,
            (a, b, c, out, d, e) =>
              wasm.worker_object(
                a,
                head.length,
                b,
                body.length,
                c,
                cf.length,
                d,
                previous.length,
                e,
                instance.id.length,
                invocation,
                out,
                out + 4,
                out + 8,
              ),
            previous,
            instance.id,
            false,
            true,
          ),
        )
        if (
          !reply ||
          reply.flags ||
          !scope.snapshot ||
          reply.body?.length > bodyLimit ||
          reply.extra.length > metadataLimit
        )
          throw new TypeError("Invalid buffered Durable Object reply")
        return {
          response: new Response(reply.body, JSON.parse(decoder.decode(reply.extra))),
          snapshot: scope.snapshot,
        }
      })
      if (result instanceof Response) return result
      if (scope.alarm !== undefined) await applyAlarmIntent(ctx, scope.alarm)
      instance.state = result.snapshot
      return result.response
    } finally {
      try {
        releaseSources(scope)
      } finally {
        closeResources(scope)
        if (scope.pendingBody && !request.body.locked) ctx.waitUntil(drain(request.body))
      }
    }
  }
  // @end
  // @alarm
  async function alarmTurn(env, ctx, instance) {
    const invocation = nextInvocation++
    const scope = invocationScope(invocation, env, ctx, null)
    scope.objectTurn = true
    try {
      const previous = instance.state
      const size = previous.length + instance.id.length
      const ptr = allocate(size)
      let accepted = false
      try {
        const bytes = new Uint8Array(wasm.memory.buffer)
        bytes.set(previous, ptr)
        bytes.set(instance.id, ptr + previous.length)
        accepted =
          inScope(invocation, scope, () =>
            callWasm(
              wasm.worker_alarm,
              ptr,
              previous.length,
              ptr + previous.length,
              instance.id.length,
              invocation,
            ),
          ) === 1
      } finally {
        if (!retired) callWasm(wasm.blood_free, ptr, size)
      }
      if (!accepted) throw new TypeError("Durable Object alarm handler requested retry")
      if (!scope.snapshot) throw new TypeError("Invalid Durable Object alarm reply")
      if (scope.alarm !== undefined) await applyAlarmIntent(ctx, scope.alarm)
      instance.state = scope.snapshot
    } finally {
      try {
        releaseSources(scope)
      } finally {
        closeResources(scope)
      }
    }
  }
  // @end
  // @sockets
  function isUpgrade(request) {
    return request.headers.get("Upgrade")?.toLowerCase() === "websocket"
  }

  function socketCall(start, input, payload, id, env, ctx, request) {
    const invocation = nextInvocation++
    const scope = invocationScope(invocation, env, ctx, request)
    try {
      const reply = inScope(invocation, scope, () =>
        exchange(input, payload, id, (a, b, c, out) =>
          start(
            a,
            input.length,
            b,
            payload.length,
            c,
            id.length,
            invocation,
            out,
            out + 4,
            out + 8,
          ),
        ),
      )
      if (!reply || reply.flags || reply.body?.length > 65536 || reply.extra.length > 32768)
        throw new TypeError("Invalid WebSocket reply")
      return { ...JSON.parse(decoder.decode(reply.extra)), bytes: reply.body ?? empty }
    } finally {
      try {
        releaseSources(scope)
      } finally {
        closeResources(scope)
      }
    }
  }

  function socketClose(ws, code, reason = "") {
    try {
      ws.close(code, reason)
    } catch {
      try {
        ws.close()
      } catch {
        /* Already disconnected. */
      }
    }
  }

  function socketEvent(ws, state, id, kind, message, code = 0, reason = "", clean = false) {
    const terminal = kind === "close" || kind === "error"
    try {
      if (id.length) state = ws.deserializeAttachment()
      if (!state && terminal) state = { attachment: "", sent: 0 }
      if (
        typeof state?.attachment !== "string" ||
        !Number.isSafeInteger(state.sent) ||
        state.sent < 0
      )
        throw new TypeError("Invalid WebSocket attachment")
      let payload = empty
      if (!terminal) {
        const text = typeof message === "string"
        if ((text ? message.length : message.byteLength) > 65536) {
          socketClose(ws, 1009)
          return false
        }
        payload = text ? encoder.encode(message) : new Uint8Array(message)
        if (payload.length > 65536) {
          socketClose(ws, 1009)
          return false
        }
        kind = text ? "text" : "binary"
      }
      const input = encoder.encode(
        JSON.stringify({ kind, attachment: state.attachment, code, reason, clean }),
      )
      const action = socketCall(wasm.worker_socket, input, payload, id)
      if (terminal) {
        socketClose(ws, kind === "error" ? 1011 : 1000)
        return false
      }
      if (action.kind === "close") {
        socketClose(ws, action.code, action.reason)
        return false
      }
      if (!["none", "text", "binary"].includes(action.kind))
        throw new TypeError("Socket handler failed")
      // Some runtimes omit bufferedAmount. Cap lifetime output there so
      // lack of a drain signal cannot create an unbounded send queue.
      const size = action.kind === "none" ? 0 : action.bytes.length + 16
      const pending = typeof ws.bufferedAmount === "number" ? ws.bufferedAmount : state.sent
      if (pending + size > 1024 * 1024) {
        socketClose(ws, 1009)
        return false
      }
      state.sent = pending + size
      state.attachment = action.attachment
      if (id.length) ws.serializeAttachment(state)
      if (action.kind === "text") ws.send(exactDecoder.decode(action.bytes))
      if (action.kind === "binary") ws.send(action.bytes)
      return true
    } catch {
      socketClose(ws, 1011)
      return false
    }
  }

  function listen(ws, state) {
    const handlers = {
      message: (event) => dispatch("message", event),
      close: (event) => dispatch("close", event),
      error: (event) => dispatch("error", event),
    }
    function detach() {
      for (const [type, fn] of Object.entries(handlers)) ws.removeEventListener(type, fn)
    }
    function dispatch(kind, event) {
      if (runtime.retired) runtime = createRuntime()
      if (
        !runtime.socketEvent(
          ws,
          state,
          empty,
          kind,
          event.data,
          event.code,
          event.reason,
          event.wasClean,
        )
      )
        detach()
    }
    try {
      ws.accept()
      for (const [type, fn] of Object.entries(handlers)) ws.addEventListener(type, fn)
      return detach
    } catch (error) {
      detach()
      throw error
    }
  }

  async function upgrade(request, env, ctx, id = empty) {
    if (request.method !== "GET" || request.body) return new Response(null, { status: 400 })
    const head = requestHead(request)
    if (head.length > metadataLimit) return new Response(null, { status: 431 })
    let server, detach
    try {
      const action = socketCall(wasm.worker_upgrade, head, empty, id, env, ctx, request)
      if (action.kind === "reject") return new Response(null, { status: action.code })
      // @hibernation
      if (action.kind === "forward" && !id.length) {
        const ns = fetchBinding(env, { family: "durable", binding: action.binding })
        if (!ns) throw new TypeError("Missing WebSocket namespace")
        return await ns.get(ns.idFromString(action.object_id)).fetch(request)
      }
      // @sockets
      if (action.kind !== "pair") throw new TypeError("Invalid upgrade")
      const pair = new WebSocketPair()
      server = pair[1]
      server.binaryType = "arraybuffer"
      const response = new Response(null, { status: 101, webSocket: pair[0] })
      const state = { attachment: action.attachment, sent: 0 }
      if (id.length) {
        ctx.acceptWebSocket(server)
        server.serializeAttachment(state)
      } else detach = listen(server, state)
      return response
    } catch {
      detach?.()
      if (server) socketClose(server, 1011)
      return new Response(null, { status: 502 })
    }
  }
  // @end
  // @workflow_class
  function workflowTurn(env, ctx, invoke) {
    const invocation = nextInvocation++
    const scope = invocationScope(invocation, env, ctx, null)
    scope.kind = "workflow"
    try {
      return inScope(invocation, scope, () => invoke(invocation))
    } finally {
      try {
        releaseSources(scope)
      } finally {
        closeResources(scope)
      }
    }
  }

  function workflowActionReply(reply) {
    if (!reply || reply.flags !== 0 || !reply.body || reply.body.length > 2097152)
      throw new NonRetryableError("Invalid workflow action")
    try {
      return JSON.parse(exactDecoder.decode(reply.body))
    } catch {
      throw new NonRetryableError("Invalid workflow action")
    }
  }

  function workflowEventInput(event) {
    const payload = event && event.payload !== undefined ? event.payload : {}
    let payloadJson
    try {
      payloadJson = JSON.stringify(payload)
    } catch {
      throw new NonRetryableError("Workflow payload is not serializable")
    }
    if (typeof payloadJson !== "string" || encoder.encode(payloadJson).length > 65536)
      throw new NonRetryableError("Workflow payload exceeds 64 KiB")
    return JSON.stringify({
      payload_json: payloadJson,
      timestamp_ms:
        event?.timestamp instanceof Date
          ? event.timestamp.getTime()
          : Number.isSafeInteger(event?.timestamp)
            ? event.timestamp
            : 0,
      instance_id: typeof event?.instanceId === "string" ? event.instanceId : "",
      workflow_name: typeof event?.workflowName === "string" ? event.workflowName : "",
      cron: typeof event?.schedule?.cron === "string" ? event.schedule.cron : null,
      scheduled_time_ms: Number.isSafeInteger(event?.schedule?.scheduledTime)
        ? event.schedule.scheduledTime
        : null,
    })
  }

  function workflowPhaseStart(env, ctx, eventJson) {
    const metadata = contextPacket(ctx)
    const input = encoder.encode(eventJson)
    return workflowTurn(env, ctx, (invocation) =>
      workflowActionReply(
        exchange(
          input,
          empty,
          empty,
          (a, b, c, out, d) =>
            wasm.worker_workflow_start(
              a,
              input.length,
              d,
              metadata.length,
              invocation,
              out,
              out + 4,
              out + 8,
            ),
          metadata,
        ),
      ),
    )
  }

  function workflowPhaseResume(env, ctx, state, outcome) {
    const metadata = contextPacket(ctx)
    const stateBytes = encoder.encode(state)
    const outcomeBytes = encoder.encode(JSON.stringify(outcome))
    if (stateBytes.length > 65536 || outcomeBytes.length > 2097152)
      throw new NonRetryableError("Workflow continuation exceeds 64 KiB")
    return workflowTurn(env, ctx, (invocation) =>
      workflowActionReply(
        exchange(
          stateBytes,
          outcomeBytes,
          empty,
          (a, b, c, out, d) =>
            wasm.worker_workflow_resume(
              a,
              stateBytes.length,
              b,
              outcomeBytes.length,
              d,
              metadata.length,
              invocation,
              out,
              out + 4,
              out + 8,
            ),
          metadata,
        ),
      ),
    )
  }

  async function workflowPhaseStep(env, ctx, stepInput) {
    const metadata = contextPacket(ctx)
    const input = encoder.encode(JSON.stringify(stepInput))
    const invocation = nextInvocation++
    const scope = invocationScope(invocation, env, ctx, null)
    scope.kind = "workflow_step"
    try {
      let reply = inScope(invocation, scope, () =>
        exchange(
          input,
          empty,
          empty,
          (a, b, c, out, d) =>
            wasm.worker_workflow_step(
              a,
              input.length,
              d,
              metadata.length,
              invocation,
              out,
              out + 4,
              out + 8,
            ),
          metadata,
        ),
      )
      if (isStep(reply?.flags)) {
        if (typeof wasm.worker_workflow_step_resume !== "function")
          throw new NonRetryableError(
            "Workflow step bindings require workflow_step_resume with worker.WorkflowEvent",
          )
        reply = await runSteps(
          reply,
          invocation,
          { body: null },
          scope,
          metadata,
          (
            a,
            stateLen,
            b,
            infoLen,
            c,
            bytesLen,
            d,
            metadataLen,
            code,
            family,
            inv,
            headOnly,
            out,
            out4,
            out8,
          ) =>
            wasm.worker_workflow_step_resume(
              a,
              stateLen,
              b,
              infoLen,
              c,
              bytesLen,
              d,
              metadataLen,
              code,
              family,
              inv,
              headOnly,
              out,
              out4,
              out8,
            ),
        )
      }
      if (!reply || !reply.body || reply.body.length > 65536)
        throw new NonRetryableError("Invalid workflow step output")
      let text
      try {
        text = exactDecoder.decode(reply.body)
      } catch {
        throw new NonRetryableError("Invalid workflow step output")
      }
      if (reply.flags === 25) return { kind: "value", value: text }
      if (reply.flags === 26) return { kind: "retry", message: text }
      if (reply.flags === 27) return { kind: "fatal", message: text }
      throw new NonRetryableError("Invalid workflow step output")
    } finally {
      try {
        releaseSources(scope)
      } finally {
        closeResources(scope)
      }
    }
  }

  async function workflowRun(env, ctx, event, step) {
    const eventJson = workflowEventInput(event)
    let action = workflowPhaseStart(env, ctx, eventJson)
    let state = ""
    for (;;) {
      if (!action || typeof action !== "object")
        throw new NonRetryableError("Invalid workflow action")
      if (action.kind === "complete") {
        if (typeof action.output !== "string")
          throw new NonRetryableError("Invalid workflow output")
        try {
          return JSON.parse(action.output)
        } catch {
          throw new NonRetryableError("Invalid workflow output")
        }
      }
      if (action.kind === "fail") {
        throw new NonRetryableError(
          typeof action.message === "string" && action.message ? action.message : "Workflow failed",
        )
      }
      if (action.kind === "do") {
        if (
          typeof action.name !== "string" ||
          typeof action.input !== "string" ||
          typeof action.state !== "string" ||
          !action.config ||
          typeof action.config !== "object"
        )
          throw new NonRetryableError("Invalid workflow step action")
        state = action.state
        const name = action.name
        const input = action.input
        const config = action.config
        const result = await step.do(name, config, async (stepCtx) => {
          const output = await workflowPhaseStep(env, ctx, {
            name,
            input,
            attempt: Number.isInteger(stepCtx?.attempt) ? stepCtx.attempt : 1,
            step_count: Number.isInteger(stepCtx?.step?.count) ? stepCtx.step.count : 1,
          })
          if (output.kind === "value") {
            try {
              return JSON.parse(output.value)
            } catch {
              throw new NonRetryableError("Invalid workflow step result")
            }
          }
          if (output.kind === "retry") throw new Error(output.message || "Workflow step retry")
          throw new NonRetryableError(output.message || "Workflow step failed")
        })
        const resultText = JSON.stringify(result === undefined ? null : result)
        action = workflowPhaseResume(env, ctx, state, {
          kind: "do",
          result: typeof resultText === "string" ? resultText : "null",
        })
        continue
      }
      if (action.kind === "sleep") {
        if (
          typeof action.name !== "string" ||
          typeof action.state !== "string" ||
          !Number.isSafeInteger(action.duration_ms) ||
          action.duration_ms <= 0
        )
          throw new NonRetryableError("Invalid workflow sleep action")
        state = action.state
        await step.sleep(action.name, action.duration_ms)
        action = workflowPhaseResume(env, ctx, state, { kind: "sleep", result: "" })
        continue
      }
      throw new NonRetryableError("Invalid workflow action")
    }
  }
  // @end
  return {
    get retired() {
      return retired
    },
    // @workflow_class
    workflowRun,
    // @end
    // @rpc_server
    rpc(method, value) {
      const name = encoder.encode(method)
      const payload = encoder.encode(JSON.stringify(value))
      const reply = exchange(name, payload, empty, (a, b, _, out) =>
        wasm.worker_rpc(a, name.length, b, payload.length, out, out + 4, out + 8),
      )
      if (!reply?.body || reply.flags || reply.body.length > 65536) throw new Error("RPC failed")
      return JSON.parse(exactDecoder.decode(reply.body))
    },
    // @end
    // @sockets
    socketEvent,
    // @end
    // @durable
    object(request, env, ctx, instance) {
      return queueObject(instance, () => objectTurn(request, env, ctx, instance))
    },
    // @end
    // @alarm
    alarm(env, ctx, instance) {
      return queueObject(instance, () => alarmTurn(env, ctx, instance))
    },
    // @end
    // @events
    deliver,
    // @end
    async fetch(request, env, ctx) {
      return instrument(ctx, "blood.handler", () => handle(request, env, ctx))
    },
  }

  function releaseSources(scope) {
    const timers = scope.timers
    if (!timers) return
    scope.timers = null
    for (const detach of scope.transfers) detach()
    for (const timer of timers.values()) clearTimeout(timer.handle)
    if (scope.requestId) {
      scope.signal?.removeEventListener("abort", scope.disconnect)
      if (!retired) callWasm(wasm.worker_release_request, scope.requestId)
    }
    if (!retired) for (const timer of timers.values()) callWasm(wasm.worker_release_timer, timer.id)
    if (!retired) for (const id of scope.controllers) callWasm(wasm.worker_release_controller, id)
  }

  function invocationScope(id, env, ctx, request) {
    return {
      id,
      env,
      ctx,
      signal: request?.signal,
      tasks: 0,
      analyticsWrites: 0,
      streams: [],
      controllers: [],
      timers: new Map(),
      transfers: new Set(),
      downloads: new Map(),
      nextSource: 1,
      pendingBody: request?.body != null,
    }
  }

  function closeResources(scope) {
    // @rpc_client
    if (scope.rpcTargets) {
      for (const target of scope.rpcTargets.values()) disposeRpc(target)
      scope.rpcTargets.clear()
    }
    // @end
    // @readers
    closeStreams(scope)
    // @end
    // @objects
    if (!tracing && scope.r2Source) scope.r2Source = 0
    // @end
    discardDownloads(scope)
  }

  function requestHead(request) {
    return encoder.encode(
      JSON.stringify({
        method: request.method,
        url: request.url,
        headers: [...request.headers],
        has_body: request.body !== null,
        redirect: request.redirect,
        aborted: request.signal?.aborted === true,
      }),
    )
  }

  async function handle(request, env, ctx) {
    // @sockets
    if (isUpgrade(request)) return upgrade(request, env, ctx)
    // @end
    const head = requestHead(request)
    const cf = encoder.encode(request.cf == null ? "" : JSON.stringify(request.cf))
    if ((wasm.worker_resume || wasm.worker_body) && head.length + cf.length > metadataLimit) {
      if (request.body) ctx.waitUntil(drain(request.body))
      return new Response("Request metadata exceeds 128 KiB", { status: 431 })
    }
    const invocation = nextInvocation++
    const scope = invocationScope(invocation, env, ctx, request)
    let stream, streamTrace
    try {
      const live =
        scope.pendingBody &&
        (!!wasm.worker_body || inScope(invocation, scope, () => wantsStream(head, cf, invocation)))
      const metadata = contextPacket(ctx)
      const begin = (body) =>
        inScope(invocation, scope, () =>
          exchange(
            head,
            body,
            cf,
            (a, b, c, out, d) =>
              wasm.worker_fetch(
                a,
                head.length,
                b,
                body.length,
                c,
                cf.length,
                d,
                metadata.length,
                invocation,
                live,
                out,
                out + 4,
                out + 8,
              ),
            metadata,
          ),
        )
      let reply =
        live || !request.body ? begin(empty) : await bufferRequest(request, scope, bodyLimit, begin)
      // @body
      if (reply?.flags === bodyFlag.buffer || reply?.flags === bodyFlag.read) {
        reply = await runBody(reply, invocation, request, scope, metadata, head, cf)
      }
      // @end
      if (reply instanceof Response) return reply
      // @steps
      if (isStep(reply?.flags)) reply = await runSteps(reply, invocation, request, scope, metadata)
      // @end
      if (!reply) return Response.error()
      if (reply.flags === 23) throw new TypeError("Fetch requires an HTTP reply")
      const init = JSON.parse(decoder.decode(reply.extra))
      if (!reply.flags) return new Response(reply.body, init)
      if (reply.flags & 8 && !HAS_PULL)
        throw new TypeError("Missing Blood pull function for response stream")
      streamTrace = streamSpan(ctx)
      // @objects
      const id = reply.flags >>> 8
      const source = id !== 0 && id === scope.r2Source ? scope.downloads.get(id) : undefined
      const signal = request.signal
      const length = init.exact_length
      // Keep every traced response on the existing adapter. For untraced
      // plain R2 sources, also require a request signal, safe length, and no
      // replaced length declaration; otherwise keep the existing adapter.
      if (
        !tracing &&
        (reply.flags & 255) === 1 &&
        request.method !== "HEAD" &&
        signal &&
        !signal.aborted &&
        source &&
        Number.isSafeInteger(length) &&
        length >= 0 &&
        !init.length_changed
      ) {
        const { readable, writable } = new FixedLengthStream(length)
        // Validate the response before claiming the source or starting I/O.
        const response = new Response(readable, init)
        const input = takeSource(scope, request, reply.flags)
        scope.r2Source = 0
        let transfer
        try {
          transfer = input.pipeTo(writable, { signal })
        } catch (error) {
          if (!input.locked) ctx.waitUntil(input.cancel(error).catch(() => {}))
          throw error
        }
        stream = readable
        // The native pipe propagates failures and cancellation in both
        // directions. Keep scope release tied to pipe settlement.
        try {
          ctx.waitUntil(transfer.catch(() => {}).finally(() => releaseSources(scope)))
        } catch (error) {
          releaseSources(scope)
          throw error
        }
        return response
      }
      // @end
      const input = reply.flags & 1 ? takeSource(scope, request, reply.flags) : null
      const sourceId = reply.flags >>> 8
      // Only a terminal, unmodified byte stream can use larger chunks.
      // Linked fetches, deadlines, cache hits and binding bodies keep their readers.
      if (
        !tracing &&
        (reply.flags & 255) === 1 &&
        request.method !== "HEAD" &&
        scope.signal &&
        !scope.signal.aborted &&
        init.exact_length == null &&
        !init.length_changed
      ) {
        scope.largeRead = sourceId
          ? sourceId === scope.largeFetch
          : input === request.body && declaredAbove(request, 65536)
      }
      try {
        stream = liveBody(request, reply.flags, reply.body, streamTrace, scope, input)
      } catch (error) {
        // If reader acquisition failed, let the existing request drain or
        // download cancellation dispose of the source claimed above.
        if (scope.largeRead && !input.locked) {
          if (sourceId) scope.downloads.set(sourceId, input)
          else scope.pendingBody = true
        }
        throw error
      }
      if (request.method === "HEAD") {
        await stream.cancel()
        return new Response(null, init)
      }
      stream = fixedBody(scope, stream, init.exact_length)
      return new Response(stream, init)
    } catch (error) {
      scope.failedOpen = scope.passthrough
      streamTrace?.end("error")
      if (stream && !stream.locked) await stream.cancel(error)
      throw error
    } finally {
      // Only a transferred subrequest may keep its deadline through EOF.
      scope.handedOff = true
      try {
        if (!stream) releaseSources(scope)
        else if (scope.timers && !scope.transfers.size) {
          for (const timer of scope.timers.values()) clearTimeout(timer.handle)
        }
      } finally {
        closeResources(scope)
        if (scope.pendingBody && !scope.failedOpen && !request.body.locked) {
          ctx.waitUntil(drain(request.body))
        }
      }
    }
  }
}

let runtime = createRuntime()
// @rpc_server
function rpcServe(method, input, output, arg) {
  if (!rpcShape(input, arg)) throw new TypeError("Invalid RPC argument")
  if (runtime.retired) runtime = createRuntime()
  const result = runtime.rpc(method, arg)
  if (!rpcShape(output === "capability" ? "str" : output, result))
    throw new TypeError("Invalid RPC result")
  return output === "capability" ? new BloodTarget(method, result) : result
}

class BloodTarget extends RpcTarget {
  #method
  #saved
  constructor(method, saved) {
    super()
    this.#method = method
    this.#saved = saved
  }
  call(arg) {
    if (this.#saved === undefined || !rpcShape("str", arg))
      throw new TypeError("Invalid RPC target call")
    if (runtime.retired) runtime = createRuntime()
    const result = runtime.rpc(this.#method + ".call", [this.#saved, arg])
    if (!rpcShape("str", result)) throw new TypeError("Invalid RPC result")
    return result
  }
  [Symbol.dispose]() {
    this.#saved = undefined
  }
}

export class BloodRpc extends WorkerEntrypoint {
  /* RPC_SERVER */
}
// @end
// @durable
// Only owned bytes live across requests. Eviction releases them with the
// host instance; there is no isolate-wide object registry or finalizer.
class BloodObject extends DurableObject {
  #instance
  constructor(ctx, env) {
    super(ctx, env)
    this.#instance = { id: encoder.encode(ctx.id.toString()), state: new Uint8Array() }
  }
  fetch(request) {
    if (runtime.retired) runtime = createRuntime()
    return runtime.object(request, this.env, this.ctx, this.#instance)
  }
  // @end
  // @hibernation
  #socket(ws, kind, message, code, reason, clean) {
    if (runtime.retired) runtime = createRuntime()
    runtime.socketEvent(ws, null, this.#instance.id, kind, message, code, reason, clean)
  }
  webSocketMessage(ws, message) {
    this.#socket(ws, "message", message)
  }
  webSocketClose(ws, code, reason, clean) {
    this.#socket(ws, "close", undefined, code, reason, clean)
  }
  webSocketError(ws) {
    this.#socket(ws, "error")
  }
  // @end
  // @alarm
  alarm() {
    if (runtime.retired) runtime = createRuntime()
    return runtime.alarm(this.env, this.ctx, this.#instance)
  }
  // @end
  // @durable
}
/* OBJECT_EXPORT */
// @end
// @workflow_class
class BloodWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    if (runtime.retired) runtime = createRuntime()
    return runtime.workflowRun(this.env, this.ctx, event, step)
  }
}
/* WORKFLOW_CLASS */
// @end
export default {
  /* EVENTS */
  // @tail_stream
  async tailStream(onset, env, ctx) {
    if (onset.event.type !== "onset") throw new TypeError("Expected Tail onset")
    const id = onset.invocationId
    if (runtime.retired) runtime = createRuntime()
    const owner = runtime
    await owner.deliver("tail_stream", onset, env, ctx)
    // Keep only the stream identity and execution context. Every callback
    // gets a fresh scope and is awaited by the runtime.
    let closed = false
    return async (frame) => {
      if (closed || frame.invocationId !== id || frame.event.type === "onset") {
        throw new TypeError("Invalid Tail stream")
      }
      if (frame.event.type === "outcome") closed = true
      try {
        await owner.deliver("tail_stream", frame, env, ctx)
      } catch (error) {
        closed = true
        throw error
      }
    }
  },
  // @end
  // @http
  fetch(request, env, ctx) {
    if (runtime.retired) runtime = createRuntime()
    return runtime.fetch(request, env, ctx)
  },
  // @end
}
