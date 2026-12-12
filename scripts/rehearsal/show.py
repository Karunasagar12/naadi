#!/usr/bin/env python3
"""Print one session record (run.mjs output): stream events, ledger, page log, errors."""
import json, sys
r = json.load(open(sys.argv[1]))
print('marks', json.dumps(r['marks']))
for e in r['agentEvents']:
    if e['event'] == 'ledger': continue
    print(f"{e['t']:7.2f} {e['event']:9}", json.dumps(e['data'])[:150])
print('--- ledger (leash stream)')
for l in r['leashEvents']:
    d = l['data']
    print(f"{l['t']:7.2f} {d.get('tool'):22} {'ACCEPTED' if d.get('accepted') else 'refused ':8} {d.get('reason','')!s:28} {d.get('phaseBefore')}->{d.get('phaseAfter')}  | {d.get('summary')}")
print('--- page log', [(x['t'], x['kind'], x.get('text', x.get('error', ''))) for x in r['pageLog']][:20])
print('--- console', [(c['t'], c['text'][:80]) for c in r['console']], r['pageErrors'], r['actions'])
print('--- voice requests', [(x['t'], x['url'], x.get('status')) for x in r['requestFailures']])
print('--- samples (t, step, digits, status)', [(s['t'], s['step'], s['digits'], s['status']) for s in r['samples'][::6]])
