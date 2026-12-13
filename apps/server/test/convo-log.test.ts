import { describe, expect, it } from 'vitest';
import { CONVO_MAX_CHARS, convoSink, convoText, formatConvo } from '../src/agent/convo-log.js';

describe('convoText: masking and the cap', () => {
  it.each([
    ['call me on 9876543210 please', 'call me on [number] please'],
    ['my number is +91 98765 43210', 'my number is [number]'],
    ['it is 98-7654-3210 now', 'it is [number] now'],
    ['(080) 2345 6789', '[number]'],
    ['one two 1234567 is seven digits', 'one two 1234567 is seven digits'], // 7 digits: kept
    ['he is 45 and she is 32', 'he is 45 and she is 32'],
  ])('%s', (i, o) => expect(convoText(i)).toBe(o));
  it('masks keys, tokens and link codes', () => {
    expect(convoText('sk-abcdefghijkl1234')).toBe('[key]');
    expect(convoText('Bearer abcdefghijklmnop')).toBe('Bearer [key]');
    expect(convoText('open https://x.example/c/AbCdEfGhIjKlMnOpQrStUv now')).toContain('[code]');
    expect(convoText('abcdefghijklmnopqrstuvwxyz0123')).toBe('[code]');
  });
  it('caps each text at 300 characters', () => {
    const out = convoText('word '.repeat(200));
    expect(out.length).toBeLessThanOrEqual(CONVO_MAX_CHARS);
    expect(out.endsWith('…')).toBe(true);
  });
  it('is empty for anything that is not text', () => {
    expect(convoText(undefined)).toBe('');
    expect(convoText(42)).toBe('');
  });
});

describe('the line and the switch', () => {
  it('one line: convo, short id, seconds with one decimal, phase, kind, fields', () => {
    expect(formatConvo('abc123', { t: 12.345, phase: 'CPR', kind: 'caller', seq: 3, text: 'hello' })).toBe('convo abc123 12.3s CPR caller {"seq":3,"text":"hello"}');
  });
  it('is off unless AGENT_CONVERSATION_LOG is exactly 1', () => {
    const lines: string[] = [];
    for (const v of [undefined, '', '0', 'true', 'yes']) expect(convoSink((m) => lines.push(m), 'abcdefgh', { AGENT_CONVERSATION_LOG: v } as never)).toBeUndefined();
    const on = convoSink((m) => lines.push(m), 'abcdefgh', { AGENT_CONVERSATION_LOG: '1' } as never);
    on!({ t: 1, phase: 'CPR', kind: 'gate' });
    expect(lines).toEqual(['convo abcdef 1.0s CPR gate {}']);
  });
});
