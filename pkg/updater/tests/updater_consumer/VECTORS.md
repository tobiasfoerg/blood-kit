# Updater synthetic known-answer vectors (schema 3)
**TEST-ONLY / PUBLIC SEED / NON-INSTALLABLE ARTIFACT.** These are deterministic
synthetic producer fixtures, not release material. The Ed25519 seed is the public
constant `0x01` repeated 32 times. Anyone can forge signatures made with it.
Never use this seed or key for real signing, and never trust it in production.
The artifact is a valid 22-byte empty ZIP with no entries and is not an installable
application. This document is self-contained and suitable as
`pkg/updater/tests/updater_consumer/VECTORS.md`.

## Constants and encoding

- Signature algorithm: Ed25519 (RFC 8032 PureEdDSA; no prehash), over the exact JSON
  UTF-8 bytes below.
- Test seed (32 bytes, public): `0101010101010101010101010101010101010101010101010101010101010101` (`0x01` repeated 32 times).
- Public key (32 raw bytes, hex): `8a88e3dd7409f195fd52db2d3cba5d72ca6709bf1d94121bf3748801b40f6f5c`. Raw bytes are also in
  `public-key.bin`.
- Encoding helper: PKCS#8 Ed25519 private-key DER is prefix
  `302e020100300506032b657004220420` followed by the 32-byte seed; SPKI
  Ed25519 public-key DER is prefix `302a300506032b6570032100` followed by the
  32-byte public key.
- Artifact `alpha.zip` (served as `/updates/stable/alpha.zip`): 22 bytes,
  hex `504b0506000000000000000000000000000000000000` (ZIP end-of-central-directory record only: no entries,
  valid empty ZIP, noninstallable). SHA-256: `8739c76e681f900923b900c9df0ef75cf421d39cabb54650c4b9ad19b6a76d85`. The same
  artifact bytes are used for every vector.
- JSON encoding: compact UTF-8, no BOM, no whitespace outside strings, no trailing
  newline. Each `.json` file contains exactly the payload bytes. Each `.bin` file
  contains the 64 raw signature bytes followed immediately by the exact same payload
  bytes, for a total of `64 + payload length` bytes.
- Field order: `schema`, `app`, `channel`, `build`, `version`, `origin`, `artifact`,
  `size`, `sha256`, `platform`, `minimum`, `kind`, `rollout_percent`, `required`.
- Fixed fields in every payload: `schema`=3, `app`="org.example.alpha",
  `channel`="stable", `build`=42, `version`="1.2.3",
  `origin`="https://alpha.example", `artifact`="/updates/stable/alpha.zip",
  `size`=22, `sha256`="8739c76e681f900923b900c9df0ef75cf421d39cabb54650c4b9ad19b6a76d85",
  `platform`="macos-arm64", `minimum`="15.0", `kind`="application-zip".

The sequence exercises single-field changes: `(10,false)` to `(50,false)` changes
only `rollout_percent`; to `(0,false)` only `rollout_percent`; to `(0,true)` only
`required`; and `(0,true)` to `(10,true)` only `rollout_percent`.

## Summary

| File stem | `rollout_percent` | `required` | Payload bytes | `.bin` bytes | Payload SHA-256 |
|---|---:|---|---:|---:|---|
| `rollout-10-required-false` | 10 | false | 349 | 413 | `0555eaf5953ce3c7e37cece92502dc02fa62ba8d40f3ddda53569650201731f4` |
| `rollout-50-required-false` | 50 | false | 349 | 413 | `128a0f2e365454e7c87eb68a46937e4804f8151c3874acb747036e4d30080bf1` |
| `rollout-0-required-false` | 0 | false | 348 | 412 | `fe5dab1575fec966c1977518029a7f2600eac982eda07c45db9701ece9b3599a` |
| `rollout-0-required-true` | 0 | true | 347 | 411 | `262a8ce66b5b87d2dd5b1e962fe06b4827d37bb7a11e100525afad6f3a32c508` |
| `rollout-10-required-true` | 10 | true | 348 | 412 | `f44bbbad82e7e7c98d59c5a543029030c9f4f455a0a7262829ef0b732d4b6ed0` |

## Known answers

### `rollout-10-required-false`

- Files: `rollout-10-required-false.json` and `rollout-10-required-false.bin`
- `rollout_percent`: 10; `required`: false
- Payload length: 349 bytes; `.bin` length: 413 bytes
- Payload SHA-256: `0555eaf5953ce3c7e37cece92502dc02fa62ba8d40f3ddda53569650201731f4`
- Signature (64 bytes, hex): `676f548b7c8952466c19ac18f11237e2665ee2e891053bb3d22a9d35ee0de89f2125379cb1bafdfb867f570ea0730dbcfe8483f2a9fae95211cf015c0018e408`

Exact payload bytes (UTF-8, no trailing newline):

```json
{"schema":3,"app":"org.example.alpha","channel":"stable","build":42,"version":"1.2.3","origin":"https://alpha.example","artifact":"/updates/stable/alpha.zip","size":22,"sha256":"8739c76e681f900923b900c9df0ef75cf421d39cabb54650c4b9ad19b6a76d85","platform":"macos-arm64","minimum":"15.0","kind":"application-zip","rollout_percent":10,"required":false}
```

The corresponding `.bin` is the 64 signature bytes above followed by these exact payload bytes.

### `rollout-50-required-false`

- Files: `rollout-50-required-false.json` and `rollout-50-required-false.bin`
- `rollout_percent`: 50; `required`: false
- Payload length: 349 bytes; `.bin` length: 413 bytes
- Payload SHA-256: `128a0f2e365454e7c87eb68a46937e4804f8151c3874acb747036e4d30080bf1`
- Signature (64 bytes, hex): `7d49bfa81aaa4d966422e995a2ab94be0f0d5bf884b374bf59874191e1eb89a61d9d96371f0abea605bb93d3b16f1caef055f3b2d424ec91fe94535a60081b07`

Exact payload bytes (UTF-8, no trailing newline):

```json
{"schema":3,"app":"org.example.alpha","channel":"stable","build":42,"version":"1.2.3","origin":"https://alpha.example","artifact":"/updates/stable/alpha.zip","size":22,"sha256":"8739c76e681f900923b900c9df0ef75cf421d39cabb54650c4b9ad19b6a76d85","platform":"macos-arm64","minimum":"15.0","kind":"application-zip","rollout_percent":50,"required":false}
```

The corresponding `.bin` is the 64 signature bytes above followed by these exact payload bytes.

### `rollout-0-required-false`

- Files: `rollout-0-required-false.json` and `rollout-0-required-false.bin`
- `rollout_percent`: 0; `required`: false
- Payload length: 348 bytes; `.bin` length: 412 bytes
- Payload SHA-256: `fe5dab1575fec966c1977518029a7f2600eac982eda07c45db9701ece9b3599a`
- Signature (64 bytes, hex): `5c6909e5d332e44678163983af24c55bb327943593a992393f8e6656583fa88f615fef69a294dab372d4617541a80f25197ea3ec0efea17f78c3cad9784bda09`

Exact payload bytes (UTF-8, no trailing newline):

```json
{"schema":3,"app":"org.example.alpha","channel":"stable","build":42,"version":"1.2.3","origin":"https://alpha.example","artifact":"/updates/stable/alpha.zip","size":22,"sha256":"8739c76e681f900923b900c9df0ef75cf421d39cabb54650c4b9ad19b6a76d85","platform":"macos-arm64","minimum":"15.0","kind":"application-zip","rollout_percent":0,"required":false}
```

The corresponding `.bin` is the 64 signature bytes above followed by these exact payload bytes.

### `rollout-0-required-true`

- Files: `rollout-0-required-true.json` and `rollout-0-required-true.bin`
- `rollout_percent`: 0; `required`: true
- Payload length: 347 bytes; `.bin` length: 411 bytes
- Payload SHA-256: `262a8ce66b5b87d2dd5b1e962fe06b4827d37bb7a11e100525afad6f3a32c508`
- Signature (64 bytes, hex): `0eb9454848784af15c2e5b2c58e26b7ebdb5ed5224c39dfa43f18f6357d9fd28a64dec6dd60e67db75bbca800827dfc20ee5574b350c062bb5777c08bae18b08`

Exact payload bytes (UTF-8, no trailing newline):

```json
{"schema":3,"app":"org.example.alpha","channel":"stable","build":42,"version":"1.2.3","origin":"https://alpha.example","artifact":"/updates/stable/alpha.zip","size":22,"sha256":"8739c76e681f900923b900c9df0ef75cf421d39cabb54650c4b9ad19b6a76d85","platform":"macos-arm64","minimum":"15.0","kind":"application-zip","rollout_percent":0,"required":true}
```

The corresponding `.bin` is the 64 signature bytes above followed by these exact payload bytes.

### `rollout-10-required-true`

- Files: `rollout-10-required-true.json` and `rollout-10-required-true.bin`
- `rollout_percent`: 10; `required`: true
- Payload length: 348 bytes; `.bin` length: 412 bytes
- Payload SHA-256: `f44bbbad82e7e7c98d59c5a543029030c9f4f455a0a7262829ef0b732d4b6ed0`
- Signature (64 bytes, hex): `20acd0f08d7c90a1d11496d198b0bab3bc1e5aab351c02ea4fd22828135f0a4ae016468a7952a9179b9fffd4cbec7b97bf923ef939e5df3b7e2fd5aa51a02d02`

Exact payload bytes (UTF-8, no trailing newline):

```json
{"schema":3,"app":"org.example.alpha","channel":"stable","build":42,"version":"1.2.3","origin":"https://alpha.example","artifact":"/updates/stable/alpha.zip","size":22,"sha256":"8739c76e681f900923b900c9df0ef75cf421d39cabb54650c4b9ad19b6a76d85","platform":"macos-arm64","minimum":"15.0","kind":"application-zip","rollout_percent":10,"required":true}
```

The corresponding `.bin` is the 64 signature bytes above followed by these exact payload bytes.

## Direct reproduction and verification

With any standard Ed25519 API that accepts a 32-byte seed and returns 64-byte signatures:

```text
seed = 32 bytes, each 0x01
private_key = Ed25519 key derived from seed (RFC 8032)
public_key = 32-byte public key shown above
for each vector in summary order:
    payload = exact bytes of <file stem>.json
    signature = Ed25519_Sign(private_key, payload)  # no prehash
    assert signature == first 64 bytes of <file stem>.bin
    assert <file stem>.bin == signature + payload
    assert Ed25519_Verify(public_key, payload, signature)
    assert sha256(alpha.zip) == payload.sha256 and len(alpha.zip) == payload.size
```

No private key material is stored here beyond the intentionally public 32-byte
test seed. File integrity hashes for every fixture are in `SHA256SUMS` (which
excludes itself).
