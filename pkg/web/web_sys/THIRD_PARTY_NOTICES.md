# Third-party notices

This repository contains original code licensed under the MIT License (see `LICENSE`) together with third-party data and adapted test material. The third-party material remains under the licenses reproduced below. Nothing in the MIT License limits or supersedes those terms.

## Summary

| Component | Where it appears | License |
| --- | --- | --- |
| WHATWG URL, Fetch, Encoding and DOM interface definitions | [Selected declarations](idl/README.md) and generated bindings | BSD 3-Clause for portions incorporated into source code; CC BY 4.0 for the upstream works otherwise |
| WHATWG Encoding Standard data and derived fixtures | `src/encoding_labels.blood`, `src/encoding_single_byte_indices.blood`, `src/encoding_multibyte_indices.blood`, `src/encoding_fixtures_tests.blood`, `src/encoding_multibyte_tests.blood`, and other derived encoding material | BSD 3-Clause for portions incorporated into source code; CC BY 4.0 for the upstream work otherwise |
| Unicode Character Database 18.0.0 | `src/url_idna_properties.blood` | Unicode License V3 |
| Web Platform Tests (WPT) test material | `src/encoding_wpt_tests.blood`, `src/json_response_tests.blood`, `src/headers_tests.blood` and the repository `pkg/web/wpt/` corpus | BSD 3-Clause |

The rest of the package is original code by Tobias Foerg (`tobiasfoerg`) under the MIT License in `LICENSE`. Standards documents referenced in comments (WHATWG Fetch, URL, Encoding, Streams, DOM, HTML, Infra, MIME Sniffing, XHR; W3C File API and Service Workers; Unicode UTS #46; RFCs) are cited as specifications, not bundled as source text.

---

## 1. WHATWG interface definitions and Encoding Standard data

The [URL](https://url.spec.whatwg.org/), [Fetch](https://fetch.spec.whatwg.org/),
[Encoding](https://encoding.spec.whatwg.org/) and [DOM](https://dom.spec.whatwg.org/)
standards by WHATWG supply the selected declarations. We resolve mixins, select
arities and getters, rename methods and convert signatures into Blood, Wasm
and JavaScript (`src/host_generated.blood`, `src/host_extras_generated.blood`,
`host/{wasm,extended}.blood.in`, `host/{generated,extended}.mjs`).
See [WebRef extract hashes](../tools/webidl/provenance.json) and the
[DOM license](https://github.com/whatwg/dom/blob/b86566b9cb3a6bd21feaf0ebc9e8c61a78f68111/LICENSE).
License references identify terms; the extracts do not identify spec commits.

The copyright statement and terms below also apply to the selected WebIDL declarations and derived bindings. Upstream licenses: [URL](https://github.com/whatwg/url/blob/a08ef586d5425254f5555838ab91ef80445b5843/LICENSE), [Fetch](https://github.com/whatwg/fetch/blob/a6bf6049c21a475a4eb11e747021201174f1d683/LICENSE), [Encoding](https://github.com/whatwg/encoding/blob/12e5ae955f719d0cbb597547af9e1c68b28db923/LICENSE).

**Files:** `src/encoding_labels.blood`, `src/encoding_single_byte_indices.blood`, `src/encoding_multibyte_indices.blood`, `src/encoding_fixtures_tests.blood`, `src/encoding_multibyte_tests.blood`, and any other encoding data or fixtures derived from the WHATWG Encoding Standard.

**Upstream sources:**
- <https://encoding.spec.whatwg.org/encodings.json> — snapshot dated 2026-12-29; SHA-256 `078212b3697f60b81225b6671bd9da2604497abff0aa8e96e4d46605c02ac9e7`
- <https://encoding.spec.whatwg.org/indexes.json> — snapshot dated 2026-12-29; SHA-256 `b7c8961095f0b4cae8f4a16a5011e7c84047a60c1277e28ee8df9e56074ee509`
- Individual tables: <https://encoding.spec.whatwg.org/index-*.txt>
- Upstream license: <https://github.com/whatwg/encoding/blob/main/LICENSE>

**Upstream copyright and license statement:**

> Copyright © WHATWG (Apple, Google, Mozilla, Microsoft).
>
> This work is licensed under a Creative Commons Attribution 4.0 International License. To the extent portions of it are incorporated into source code, such portions in the source code are licensed under the BSD 3-Clause License instead.

License link for the upstream work: <https://creativecommons.org/licenses/by/4.0/legalcode>

**Changes made:** The JSON label tables and character-index tables were converted into Blood enums and constant arrays. Derived test fixtures and expected fingerprints were calculated from the published WHATWG tables and decoder algorithms. The tables were reduced or packed for the decoders used here. The WHATWG Encoding Standard and its data are not affiliated with or endorsed by this package.

Because portions of the upstream work are incorporated into source code, the following BSD 3-Clause terms apply to those portions:

```text
BSD 3-Clause License

Copyright © WHATWG (Apple, Google, Mozilla, Microsoft).

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

---

## 2. Unicode Character Database 18.0.0

**File:** `src/url_idna_properties.blood`

**Upstream sources:**
- <https://www.unicode.org/Public/18.0.0/ucd/extracted/DerivedBidiClass.txt>
- <https://www.unicode.org/Public/18.0.0/ucd/extracted/DerivedJoiningType.txt>
- <https://www.unicode.org/Public/18.0.0/ucd/extracted/DerivedCombiningClass.txt>
- License: <https://www.unicode.org/license.txt>

**Changes made:** Extracted the Bidi_Class, Joining_Type, Joining_Group, and Canonical_Combining_Class ranges, applied the `@missing` defaults, merged adjacent equal entries, and packed the result into a lookup array used by the UTS #46 ContextJ and Bidi checks.

```text
UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright © 1991-2026 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.

Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.
```

---

## 3. Web Platform Tests (WPT)

**Files:** `src/encoding_wpt_tests.blood`, `src/json_response_tests.blood`, `src/headers_tests.blood` and the selected repository-level [WPT corpus](../wpt/provenance.json). `src/response.blood` also cites WPT behavior tests for redirect and Content-Type initialization.

**Upstream revision:** `268d47fe0e5c674060fc32e088cf956d754715b0` of <https://github.com/web-platform-tests/wpt>

**Source files used or referenced:**
- `encoding/iso-2022-jp-decoder.any.js`
- `encoding/textdecoder-eof.any.js`
- `encoding/textdecoder-mistakes.any.js`
- `encoding/legacy-mb-schinese/gb18030/gb18030-decoder.any.js`
- `fetch/api/response/response-static-json.any.js`
- `fetch/api/headers/headers-no-cors.any.js`
- `fetch/api/headers/headers-forbidden-override.any.js`
- `fetch/api/response/response-static-redirect.any.js` (behavioral reference)
- `fetch/api/response/response-init-contenttype.any.js` (behavioral reference)

**Upstream license:** <https://github.com/web-platform-tests/wpt/blob/268d47fe0e5c674060fc32e088cf956d754715b0/LICENSE.md>

**Changes made:** Adapted JavaScript test cases and byte/string vectors into Blood test functions and assertions. This package is not a full WPT run and does not claim WPT conformance. The WPT project is not affiliated with or endorsed by this package.

```text
# The 3-Clause BSD License

Copyright © web-platform-tests contributors

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

---

## 4. Toolchain dependency (not vendored)

This package is written in Blood and requires the Blood toolchain at the version pinned by its workspace (the source snapshot used Blood `0.0.30`). The Blood toolchain and standard library are separate works under their own licenses (the upstream Blood repository uses the MIT License). They are not included in this repository. If you distribute compiled binaries containing Blood runtime or standard-library code, include the notices required by that toolchain in addition to this file.

## Keeping notices with distributions

Keep this file and `LICENSE` with the repository and with every source archive or package you distribute. If you distribute compiled binaries or generated documentation, include this file (or the applicable notices above) in the documentation or other materials accompanying the binary distribution, because license notices in source comments are not preserved in compiled output.
