#!/usr/bin/env python3
"""Free-flow rehearsal times. python3 flow-times.py <outDir> <serverLog> [name-prefix]
Per scene (seconds on the run's clock, Start tap = 0): first spoken word (Live audio, else the first recorded clip), the opening
line and first question as the server's trace heard the voice say them, compressions (first counting state), the stop,
and how long the SPOKEN count was ducked (a clip or the Live voice audible while the count was running)."""
import glob, json, os, re, sys
d, log = sys.argv[1], sys.argv[2]
prefix = sys.argv[3] if len(sys.argv) > 3 else ''
trace = []
for l in open(log):
    if 'AGENT_TRACE' not in l: continue
    raw = l.split('AGENT_TRACE', 1)[1].strip().split(' ', 1)[1]
    t = re.search(r'"t":(\d+)', raw); ty = re.search(r'"type":"([^"]+)"', raw)
    if not t or not ty: continue
    trace.append((int(t.group(1)), ty.group(1), raw))
def voice_sentences(t0, t1):
    out, buf, start = [], [], None
    for t, ty, raw in trace:
        if t < t0 or t > t1: continue
        if ty == 'session.output_transcript.delta':
            m = re.search(r'"delta":"((?:[^"\\]|\\.)*)"', raw)
            x = json.loads('"' + m.group(1) + '"') if m else ''
            if start is None: start = t
            buf.append(x)
            if re.search(r'[.!?।]\s*$', x): out.append((start, ''.join(buf).strip())); buf, start = [], None
    if buf: out.append((start, ''.join(buf).strip()))
    return out
def merge(iv):
    iv = sorted(iv); out = []
    for a, b in iv:
        if out and a <= out[-1][1]: out[-1][1] = max(out[-1][1], b)
        else: out.append([a, b])
    return out
for f in sorted(glob.glob(os.path.join(d, '*.json'))):
    name = os.path.basename(f)[:-5]
    if not name.startswith(prefix): continue
    r = json.load(open(f))
    t0 = r['marks']['startTapAtMs']; end = t0 + (r['secs'] + 5) * 1000
    rel = lambda ms: (ms - t0) / 1000
    pl = r['pageLog']
    live = r['marks'].get('firstLiveAudioS')
    clips = [x['t'] for x in pl if x['kind'] == 'audio_play']
    cands = [x for x in ([live] + clips[:1]) if x is not None]
    first_word = min(cands) if cands else None
    sents = [(rel(t), s) for t, s in voice_sentences(t0, end)]
    opening = next((t for t, s in sents if re.search(r"here with you|guide you", s)), None)
    question = next((t for t, s in sents if re.search(r"respon|shoulder|shout", s, re.I)), None)
    # the opening and the first question are recorded clips now: the 1st and 2nd clip the page played
    if question is None and len(clips) >= 2: question = clips[1]
    if opening is None and clips: opening = clips[0]
    opening_ends = next((x['t'] for x in pl if x['kind'] == 'audio_ended'), None)
    counting = r['marks'].get('firstCountingTrueS')
    # the page's own count starts when its state turns counting; the first digit lit is the screen's proof
    digit = next((s['t'] for s in r['samples'] if s.get('digits')), None)
    led = [(l['t'], l['data']) for l in r['leashEvents'] if l['event'] == 'ledger']
    stop = next((t for t, x in led if x.get('tool') == 'stop_cpr' and x.get('accepted')), None)
    acts = [(t, x.get('summary', '')) for t, x in led if x.get('tool') == 'coach_action']
    # ducked: clip playing or Live audible, while the count is running
    iv, on = [], None
    for x in sorted(pl, key=lambda x: x['t']):
        if x['kind'] == 'audio_play': on = x['t']
        elif x['kind'] == 'audio_ended' and on is not None: iv.append([on, x['t']]); on = None
    lo = None
    for x in sorted(pl, key=lambda x: x['t']):
        if x['kind'] == 'live_on': lo = x['t']
        elif x['kind'] == 'live_off' and lo is not None: iv.append([lo, x['t']]); lo = None
    c0 = counting if counting is not None else (digit if digit is not None else None)
    ducked = 0.0
    if c0 is not None:
        for a, b in merge(iv):
            a, b = max(a, c0), min(b, stop if stop is not None else r['secs'])
            if b > a: ducked += b - a
    f1 = lambda x: '-' if x is None else f'{x:.1f}'
    print(f"{name:22} first word {f1(first_word)} | opening clip {f1(opening)}-{f1(opening_ends)} | first question starts {f1(question)} | compressions (server state) {f1(counting)}, first digit {f1(digit)} | stop {f1(stop)} | spoken count ducked {ducked:.1f} s")
    for t, s in acts: print(f"{'':22}   coach action at {t:.1f}: {s}")
    for t, s in sents[:40]:
        if t is not None and (opening is None or t >= (opening or 0) - 0.1): pass
