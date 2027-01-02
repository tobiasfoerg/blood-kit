# WebIDL coverage

Generated from @webref/idl 3.88.3 with webidl2 24.5.0.
Parsed 349 specifications, 3729 declarations and 11783 directly declared members.
After resolution, 71 of 79242 effective member entries have at least one binding.
There are 12 default calls and 65 opt-in calls.

Counts include mixin and inherited members on their receiving types, fields, constants and collection declarations.
Overloads count separately. Multiple arities of one declaration count once in the bound column.
These figures describe generated host calls. Portable Blood implementations have [separate coverage](../../web_sys/SUPPORT.md).

## Bound interfaces

| Interface | Bound | Effective | Remaining entries |
| --- | ---: | ---: | --- |
| AbortController | 3 | 3 | — |
| AbortSignal | 1 | 11 | static member: 3; outside reviewed call list: 5; union conversion: 2 |
| Event | 7 | 23 | outside reviewed call list: 11; container conversion: 1; const: 4 |
| Headers | 7 | 8 | iterable: 1 |
| Request | 14 | 28 | outside reviewed call list: 8; async completion: 6 |
| Response | 10 | 21 | static member: 3; outside reviewed call list: 2; async completion: 6 |
| TextDecoder | 4 | 5 | outside reviewed call list: 1 |
| TextEncoder | 3 | 4 | outside reviewed call list: 1 |
| URL | 14 | 18 | static member: 4 |
| URLSearchParams | 8 | 11 | union conversion: 1; iterable: 1; stringifier member: 1 |

See [typed signatures, arities and limits](../../web_sys/idl/README.md).

## All declarations

| Kind | Count |
| --- | ---: |
| callback interface | 3 |
| callback | 76 |
| dictionary | 1136 |
| enum | 404 |
| includes | 273 |
| interface mixin | 129 |
| interface | 1540 |
| namespace | 19 |
| typedef | 149 |

## Unbound effective members

Names referenced without a declaration or built-in mapping: CSSOMString, SVGMatrix, SVGPoint, SVGRect, WindowProxy.
These remain unresolved in the type index and have no implicit host conversion.

Each entry has one primary reason. A type outside the reviewed list may also require several conversions or new host permissions.

| Reason | Count |
| --- | ---: |
| async completion | 252 |
| async_iterable | 3 |
| callback lifetime | 19 |
| const | 5415 |
| container conversion | 87 |
| dictionary field | 4521 |
| getter member | 9 |
| inherit member | 30 |
| iterable | 17 |
| maplike | 14 |
| mixin (count bindings on including interfaces) | 1318 |
| namespace | 133 |
| outside reviewed call list | 2637 |
| restricted or unspecified exposure | 64377 |
| setlike | 10 |
| setter member | 2 |
| static member | 62 |
| stringifier member | 37 |
| union conversion | 141 |
| variadic calls | 87 |

For every definition and overload, run `node pkg/web/tools/webidl/generate.mjs --model` locally.
Inspect `definitions[].coverage` and `definitions[].members[].binding` for decisions and limits.
See [provenance](provenance.json) and [maintenance and licensing](README.md).
