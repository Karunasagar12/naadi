import { describe, expect, it } from 'vitest';
import { readSse } from '../net';

function body(chunks: string[]) {
  return new ReadableStream<Uint8Array>({
    start(c) {
      for (const x of chunks) c.enqueue(new TextEncoder().encode(x));
      c.close();
    },
  });
}
async function run(chunks: string[]) {
  const got: [string, string][] = [];
  await readSse(body(chunks), (e, d) => got.push([e, d]));
  return got;
}

describe('readSse', () => {
  it('parses an event split across chunks, even mid-line', async () => {
    expect(await run(['event: sta', 'te\nda', 'ta: {"a":1}\n', '\n'])).toEqual([['state', '{"a":1}']]);
  });
  it('joins multi-line data with newlines', async () => {
    expect(await run(['event: x\ndata: one\ndata: two\n\n'])).toEqual([['x', 'one\ntwo']]);
  });
  it('ignores comment-only blocks and comment lines inside events', async () => {
    expect(await run([': keepalive\n\n', 'event: y\n: note\ndata: 1\n\n'])).toEqual([['y', '1']]);
  });
  it('accepts CRLF, including a CR and LF split across chunks', async () => {
    expect(await run(['event: a\r\ndata: 1\r\n\r\n', 'event: b\r\ndata: 2\r', '\n\r', '\n'])).toEqual([['a', '1'], ['b', '2']]);
  });
  it('defaults the event name to message', async () => {
    expect(await run(['data: hi\n\n'])).toEqual([['message', 'hi']]);
  });
});
