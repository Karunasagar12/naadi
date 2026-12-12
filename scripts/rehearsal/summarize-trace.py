#!/usr/bin/env python3
"""Compact view of an AGENT_TRACE server log: python3 summarize-trace.py <server.log> [from_line]
Prints caller words, the voice's words, tool calls with arguments, and delegation texts, relative to the first event."""
import json, re, sys
log = sys.argv[1]
start = int(sys.argv[2]) if len(sys.argv) > 2 else 0
t0 = None
out_buf, in_buf = [], []
def flush(t, ty, buf):
    if buf: print(f"{t:7.2f} {ty:5} {''.join(buf).strip()}"); buf.clear()
last = 0.0
for n, l in enumerate(open(log)):
    if n < start or 'AGENT_TRACE' not in l: continue
    raw = l.split('AGENT_TRACE', 1)[1].strip().split(' ', 1)[1]
    t = float(re.search(r'"t":(\d+)', raw).group(1))
    if t0 is None: t0 = t
    r = (t - t0) / 1000
    ty = re.search(r'"type":"([^"]+)"', raw)
    ty = ty.group(1) if ty else '?'
    if ty == 'session.output_transcript.delta':
        if in_buf: flush(last, 'CALL', in_buf)
        d = re.search(r'"delta":"((?:[^"\\]|\\.)*)"', raw); out_buf.append(json.loads('"' + d.group(1) + '"') if d else '')
        if re.search(r'[.!?।]\s*$', out_buf[-1]): flush(r, 'VOICE', out_buf)
        last = r
    elif ty == 'session.input_transcript.delta':
        if out_buf: flush(last, 'VOICE', out_buf)
        d = re.search(r'"delta":"((?:[^"\\]|\\.)*)"', raw); in_buf.append(json.loads('"' + d.group(1) + '"') if d else '')
        last = r
    else:
        flush(last, 'VOICE', out_buf); flush(last, 'CALL', in_buf)
        if ty == 'response.event':
            m = re.search(r'"type":"response.output_item.done".*?"name":"([a-z_]+)","arguments":"((?:[^"\\]|\\.)*)"', raw)
            if m: print(f"{r:7.2f} TOOL  {m.group(1)} {json.loads(chr(34)+m.group(2)+chr(34))}")
            m = re.search(r'"type":"response.output_text.done".*?"text":"((?:[^"\\]|\\.)*)', raw)
            if m: print(f"{r:7.2f} BRAIN {m.group(1)[:300]}")
        elif ty in ('session.delegation.created', 'session.closed', 'error', 'session.started', 'session.close', 'decision.event'):
            if ty == 'decision.event':
                m = re.search(r'"choice":"(\w+)".*?"confidence":([\d.]+)', raw)
                if m and m.group(1) != 'unclear': print(f"{r:7.2f} DECIDE {m.group(1)} {m.group(2)}")
            else: print(f"{r:7.2f} {ty} {raw[:160] if ty in ('error','session.closed') else ''}")
        last = r
flush(last, 'VOICE', out_buf); flush(last, 'CALL', in_buf)
