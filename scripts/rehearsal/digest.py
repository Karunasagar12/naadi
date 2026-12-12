#!/usr/bin/env python3
"""One block per session: python3 digest.py <outDir> [name-prefix]
Measurements, the ledger, what the caller and the voice said (from the .trace.txt), and errors."""
import glob, json, os, sys

d = sys.argv[1]
prefix = sys.argv[2] if len(sys.argv) > 2 else ''
total = 0
for f in sorted(glob.glob(os.path.join(d, '*.json'))):
    name = os.path.basename(f)[:-5]
    if not name.startswith(prefix):
        continue
    r = json.load(open(f))
    total += r['secs']
    m = r['marks']
    print(f"\n=== {name}  ({r['secs']} s)")
    print(f"first Live audio {m.get('firstLiveAudioS')} s | counting true {m.get('firstCountingTrueS')} s | first play {m.get('firstPlayS')} s | digits shown {m.get('countDisplayDigitsSeen')}")
    for l in r['leashEvents']:
        x = l['data']
        print(f"  ledger {l['t']:6.2f}s {x.get('tool'):22} {'ACCEPTED' if x.get('accepted') else 'refused':8} {x.get('reason', '') or '':26} {x.get('phaseBefore')}->{x.get('phaseAfter')} | {x.get('summary')}")
    for e in r['agentEvents']:
        if e['event'] in ('mute', 'listening', 'ended') or (e['event'] == 'play'):
            print(f"  stream {e['t']:6.2f}s {e['event']} {json.dumps(e['data'])}")
    ph = [(e['t'], e['data']['phase'], e['data']['counting']) for e in r['agentEvents'] if e['event'] == 'state']
    last = None
    for t, p, c in ph:
        if (p, c) != last:
            print(f"  state  {t:6.2f}s {p} counting={c}")
            last = (p, c)
    print('  actions', r['actions'])
    print('  console/page errors', len(r['console']) + len(r['pageErrors']), '| voice-clip statuses', sorted({(x.get('status')) for x in r['requestFailures'] if x.get('kind') == 'voice-clip'}), '| speak calls', [x['kind'] for x in r['pageLog'] if x['kind'].startswith('speak')][:6])
    tr = os.path.join(d, name + '.trace.txt')
    if os.path.exists(tr):
        for line in open(tr):
            if any(k in line for k in (' CALL ', ' VOICE ', ' TOOL ', ' DECIDE ', ' BRAIN ', 'closed')):
                print('   |', line.rstrip()[:210])
print('\nTOTAL SESSION SECONDS (scheduled):', total)
