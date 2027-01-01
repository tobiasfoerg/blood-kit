// Selected overloads and getters only. See README.md in this directory.
interface URL {
  constructor(USVString url);
  readonly attribute USVString href;
  readonly attribute USVString origin;
  readonly attribute URLSearchParams searchParams;
};
interface URLSearchParams {
  USVString? get(USVString name);
  undefined append(USVString name, USVString value);
};
interface Headers {
  constructor();
  ByteString? get(ByteString name);
  undefined append(ByteString name, ByteString value);
  undefined set(ByteString name, ByteString value);
};
interface TextEncoder {
  constructor();
  Uint8Array encode(USVString input);
};
