import { describe, expect, it } from 'vitest';
import { demoTimeNote, emptyNetwork, etaText, familyCue, networkOf, reduceNetwork, suggest, type NetEvent, type ResponderSeed } from '../src/network.js';
import { LINES } from '../src/lines.js';
import { LANGS } from '../src/types.js';

const seeds: ResponderSeed[] = [
  { id: 'r1', name: 'Priya', role: 'nurse', distanceM: 400, lat: 13.08, lng: 80.27 },
  { id: 'r2', name: 'Arun', role: 'security', distanceM: 150, lat: 13.081, lng: 80.271 },
];

describe('rescue network', () => {
  it('folds responders, ambulance and hospital in order', () => {
    const s = networkOf([
      { at: 1, ev: { net: 'responders_alerted', responders: seeds } },
      { at: 2, ev: { net: 'responder', id: 'r2', status: 'declined' } },
      { at: 3, ev: { net: 'responder', id: 'r1', status: 'accepted', etaMin: 4 } },
      { at: 4, ev: { net: 'ambulance', status: 'dispatched', unit: 'TN-108-14', etaMin: 9 } },
      { at: 5, ev: { net: 'ambulance_eta', etaMin: 6 } },
      { at: 6, ev: { net: 'hospital', status: 'prealerted', name: 'Govt General Hospital' } },
      { at: 7, ev: { net: 'hospital', status: 'ready' } },
      { at: 8, ev: { net: 'responder', id: 'r1', status: 'arrived' } },
    ]);
    expect(s.responders.map((r) => [r.id, r.status])).toEqual([
      ['r1', 'arrived'],
      ['r2', 'declined'],
    ]);
    expect(s.ambulance).toMatchObject({ status: 'dispatched', unit: 'TN-108-14', etaMin: 6 });
    expect(s.hospital).toMatchObject({ status: 'ready', name: 'Govt General Hospital' });
  });

  it('ignores impossible jumps', () => {
    const s0 = emptyNetwork();
    expect(reduceNetwork(s0, { net: 'ambulance', status: 'arrived' }, 1)).toBe(s0);
    expect(reduceNetwork(s0, { net: 'hospital', status: 'ready' }, 1)).toBe(s0);
    const s1 = reduceNetwork(s0, { net: 'responders_alerted', responders: seeds }, 1);
    expect(reduceNetwork(s1, { net: 'responder', id: 'r1', status: 'arrived' }, 2)).toEqual(s1);
    expect(reduceNetwork(s1, { net: 'responder', id: 'nobody', status: 'accepted' }, 2)).toEqual(s1);
  });

  it('cues the family with fixed lines, and asks rather than stops on arrival', () => {
    let s = reduceNetwork(emptyNetwork(), { net: 'responders_alerted', responders: seeds }, 1);
    const cues: unknown[] = [];
    const evs: NetEvent[] = [
      { net: 'responder', id: 'r1', status: 'accepted', etaMin: 4 },
      { net: 'responder', id: 'r2', status: 'accepted', etaMin: 2 },
      { net: 'ambulance', status: 'dispatched', etaMin: 9 },
      { net: 'ambulance_eta', etaMin: 3 },
      { net: 'hospital', status: 'prealerted' },
      { net: 'hospital', status: 'ready' },
      { net: 'responder', id: 'r2', status: 'arrived' },
      { net: 'responder', id: 'r1', status: 'arrived' },
      { net: 'ambulance', status: 'arrived' },
      { net: 'ambulance', status: 'arrived' },
    ];
    evs.forEach((ev, i) => {
      cues.push(familyCue(s, ev, i + 2));
      s = reduceNetwork(s, ev, i + 2);
    });
    expect(cues).toEqual([
      { news: 'RESPONDER_COMING' },
      null,
      { news: 'AMBULANCE_COMING' },
      null,
      null,
      { news: 'HOSPITAL_READY' },
      { news: 'RESPONDER_HERE' },
      null,
      { askAmbulance: true },
      null,
    ]);
  });

  it('copilot suggests only what is missing, and stops once approved', () => {
    const facts = { cprStarted: true, located: true, ended: false };
    expect(suggest(facts, emptyNetwork()).map((x) => x.action)).toEqual(['dispatch_ambulance', 'alert_responders']);
    let s = reduceNetwork(emptyNetwork(), { net: 'copilot', action: 'dispatch_ambulance', by: 'operator' }, 1);
    s = reduceNetwork(s, { net: 'ambulance', status: 'dispatched', etaMin: 8 }, 2);
    expect(suggest(facts, s).map((x) => x.action)).toEqual(['alert_responders', 'prealert_hospital']);
    expect(suggest({ ...facts, ended: true }, s)).toEqual([]);
  });

  it('network lines exist in every language and say no numbers', () => {
    for (const lang of LANGS)
      for (const id of ['RESPONDER_COMING', 'RESPONDER_HERE', 'AMBULANCE_COMING', 'HOSPITAL_READY'] as const) {
        expect(LINES[lang][id].length).toBeGreaterThan(10);
        expect(LINES[lang][id]).not.toMatch(/\d/);
      }
  });
});

describe('demo time label', () => {
  it('leaves real-time ETAs alone', () => {
    expect(demoTimeNote(60_000)).toBeNull();
    expect(etaText(8, 60_000)).toBe('8 min');
  });
  it('labels sped-up ETAs as demo time', () => {
    expect(demoTimeNote(10_000)).toBe('demo time, 1 min = 10 s');
    expect(etaText(8, 10_000)).toBe('8 min · demo time, 1 min = 10 s');
    expect(demoTimeNote(2_500)).toBe('demo time, 1 min = 2.5 s');
    expect(demoTimeNote(100)).toBe('demo time, 1 min = 0.1 s');
  });
  it('does not guess when the minute length is unknown', () => {
    expect(demoTimeNote(null)).toBeNull();
    expect(demoTimeNote(undefined)).toBeNull();
    expect(etaText(5, undefined)).toBe('5 min');
    expect(etaText(null, 10_000)).toBe('? min · demo time, 1 min = 10 s');
  });
});
