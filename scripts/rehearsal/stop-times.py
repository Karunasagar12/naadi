#!/usr/bin/env python3
"""Where the time goes from the caller's trigger sentence to the stop. python3 stop-times.py <outDir> [name-prefix]
All times are seconds on the run's own clock (the Start tap is 0). `say start` is when the recorded caller begins playing the
trigger line (it includes a little lead-in silence in the recording); `say end` is start plus the recording's length."""
import glob, json, os, sys

d = sys.argv[1]
prefix = sys.argv[2] if len(sys.argv) > 2 else ''
for f in sorted(glob.glob(os.path.join(d, '*.json'))):
    name = os.path.basename(f)[:-5]
    if not name.startswith(prefix):
        continue
    r = json.load(open(f))
    said = [s for s in r['said'] if s['say'] != 'collapse']
    if not said:
        continue
    trig = said[0]
    led = [(l['t'], l['data']) for l in r['leashEvents'] if l['event'] == 'ledger']
    ask = next((t for t, x in led if x.get('tool') == 'ask_stop_confirmation' and x.get('accepted')), None)
    stop = next((t for t, x in led if x.get('tool') == 'stop_cpr' and x.get('accepted')), None)
    played = r['playedAt'][0] if r.get('playedAt') else None
    plays = [e['t'] for e in r['agentEvents'] if e['event'] == 'play' and e['data'].get('confirmationId') is not None]
    reply = said[1] if len(said) > 1 else None
    end = trig['t'] + trig['durS']

    def f1(x):
        return '-' if x is None else f'{x:.1f}'

    def gap(a, b):
        return '-' if a is None or b is None else f'{b - a:.1f}'
    print(f'{name:24} say start {f1(trig["t"])} end {f1(end)} | question asked {f1(ask)} (+{gap(end, ask)} after end) plays {f1(plays[0] if plays else None)} ended {f1(played)} '
          f'| reply starts {f1(reply["t"] if reply else None)} | stop {f1(stop)} | say start -> stop {gap(trig["t"], stop)} s, say end -> stop {gap(end, stop)} s')
