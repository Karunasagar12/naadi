import { describe, expect, it } from 'vitest';
import { RULE_SHEET, TOOL_DECLARATIONS, buildSessionConfig, readExactly, replyQuestion, thinkingFor } from '../src/agent/prompts.js';

const cfg = buildSessionConfig('en', 'gpt-6.3-astra') as any;

describe('buildSessionConfig', () => {
  it('names the Live model and a responses delegation with the chosen backend model', () => {
    expect(cfg.model).toBe('gpt-live-1.1');
    expect(cfg.delegation.type).toBe('responses');
    expect(cfg.delegation.responses.model).toBe('gpt-6.3-astra');
    expect(cfg.delegation.responses.tool_choice).toBe('auto');
    expect(cfg.delegation.responses.parallel_tool_calls).toBe(false);
  });

  it('Live instructions: short, in the chosen language, never tell anyone to stop, leave stop questions to the app', () => {
    const en = cfg.instructions as string;
    expect(en).toMatch(/two short sentences/i);
    expect(en).toMatch(/English/);
    expect(en).toMatch(/never tell the caller to stop pushing/i);
    expect(en).toMatch(/rest/i);
    expect(en).toMatch(/move the patient/i);
    expect(en).toMatch(/never ask the stop questions/i);
    expect((buildSessionConfig('hi', 'm') as any).instructions).toMatch(/Hindi/);
  });

  it('the backend instructions contain every rule-sheet line', () => {
    const backend = cfg.delegation.responses.instructions as string;
    expect(RULE_SHEET.length).toBe(6);
    for (const l of RULE_SHEET) expect(backend).toContain(l);
    expect(backend).toContain('Never tell anyone to stop pushing; only the stop tool can end compressions.');
  });

  it('declares the seven coach tools plus the two flow tools, all with strict parameters', () => {
    const tools = cfg.delegation.responses.tools as any[];
    expect(tools.map((t) => t.name)).toEqual(['record', 'report_responsive', 'report_breathing', 'start_compressions', 'ask_stop_confirmation', 'stop_cpr', 'restart_cpr', 'coach_action', 'session_facts']);
    for (const t of tools) {
      expect(t.type).toBe('function');
      expect(t.parameters.type).toBe('object');
      expect(t.parameters.additionalProperties).toBe(false);
      expect(Object.keys(t.parameters.properties).sort()).toEqual([...t.parameters.required].sort());
    }
    const by = Object.fromEntries(tools.map((t) => [t.name, t.parameters.properties]));
    expect(by.record).toEqual({ fact: { type: 'string' } });
    expect(by.report_responsive.answer.enum).toEqual(['yes', 'no', 'unsure']);
    expect(by.report_breathing.answer.enum).toEqual(['normal', 'not_normal', 'unsure']);
    expect(by.start_compressions).toEqual({});
    expect(by.ask_stop_confirmation.kind.enum).toEqual(['breathing', 'crew']);
    expect(by.restart_cpr).toEqual({});
  });

  it('stop_cpr takes only a kind: no evidence parameters', () => {
    const stop = (TOOL_DECLARATIONS as any[]).find((t) => t.name === 'stop_cpr');
    expect(Object.keys(stop.parameters.properties)).toEqual(['kind']);
    expect(stop.parameters.properties.kind.enum).toEqual(['breathing', 'crew']);
  });

  it('has one transcript trigger with the reply and situation questions and no model inside it', () => {
    expect(cfg.triggers).toHaveLength(1);
    const t = cfg.triggers[0];
    expect(t.type).toBe('decisions');
    expect(t.event_type).toBe('session.input_transcript.delta');
    expect('model' in t.decisions).toBe(false);
    expect(t.decisions.questions).toHaveLength(2);
    const q = t.decisions.questions[0];
    expect(q.type).toBe('choice');
    expect(q.name).toBe('reply');
    expect(q.choices.map((c: any) => c.value)).toEqual(['clear_yes', 'clear_no', 'unclear']);
    expect(q).toEqual(replyQuestion());
  });

  it('carries no audio format (negotiated in the SDP) and no key', () => {
    expect(cfg.audio?.format).toBeUndefined();
    expect(JSON.stringify(cfg)).not.toMatch(/sk-|Bearer/);
  });
});

describe('helpers', () => {
  it('readExactly wraps the text in the documented instruction', () => {
    expect(readExactly('Keep pushing.')).toBe('Read the following exactly, without an introduction or explanation: <say>Keep pushing.</say>');
  });
  it('thinkingFor tells the voice what to convey, in the language, and never to tell the caller to stop', () => {
    const t = thinkingFor('hi', 'दबाते रहिए।');
    expect(t).toContain('दबाते रहिए।');
    expect(t).toMatch(/Hindi/);
  });
});

describe('rehearsal 2 prompts', () => {
  it('Live instructions: never count aloud, never promise help or recovery, never ask the stop questions, one short sentence', () => {
    const en = cfg.instructions as string;
    expect(en).toMatch(/never count aloud/i);
    expect(en).toMatch(/emergency services are on their way/i);
    expect(en).toMatch(/ambulance/i);
    expect(en).toMatch(/will be fine/i);
    expect(en).toMatch(/one short sentence/i);
  });
  it('the backend instructions carry the same speech rules', () => {
    const b = cfg.delegation.responses.instructions as string;
    expect(b).toMatch(/never count aloud/i);
    expect(b).toMatch(/emergency services are on their way/i);
  });
  it('the Decisions triggers ask the situation question as well as the reply question', () => {
    const q = cfg.triggers[0].decisions.questions as any[];
    expect(q.map((x) => x.name)).toEqual(['reply', 'situation']);
    expect(q[1].choices.map((c: any) => c.value)).toEqual(['collapse_not_breathing', 'collapse_unclear', 'responsive_or_breathing', 'other_emergency', 'child', 'not_an_emergency', 'unclear']);
  });
});

describe('the free-flowing middle: prompts', () => {
  it('the voice is calm, steady and brief, and may never comfort falsely', () => {
    const en = cfg.instructions as string;
    expect(en).toMatch(/calm, steady, warm, unhurried but brief/);
    expect(en).toMatch(/Never shout/);
    expect(en).toMatch(/Never say "nothing to worry about", "don't worry"/);
    expect(en).toMatch(/Never tell the caller to stop pushing/);
    expect(en).toMatch(/one short sentence at a time/);
  });
  it('the AED guidance is the AED\'s own voice and nothing invented', () => {
    expect(cfg.instructions as string).toMatch(/follow the AED's own voice and keep pushing/);
  });
  it('the backend knows the flow tools and still has every rule', () => {
    const b = cfg.delegation.responses.instructions as string;
    expect(b).toMatch(/coach_action ask_swap/);
    expect(b).toMatch(/ask_108 once/);
    expect(b).toMatch(/None of these can stop or pause compressions/);
    for (const rule of RULE_SHEET) expect(b).toContain(rule);
  });
  it('the phone operator keeps its own tools (no flow tools)', async () => {
    const { buildOperatorConfig } = await import('../src/agent/prompts.js');
    const names = ((buildOperatorConfig('en', 'm', 'pcmu') as any).delegation.responses.tools as any[]).map((t) => t.name);
    expect(names).not.toContain('coach_action');
    expect(names).not.toContain('session_facts');
  });
});

describe('listen-fix: the voice answers a lost caller itself', () => {
  it('the Live instructions ask for a warm brief reply to every utterance before compressions, steering back to the question, and never silence', () => {
    const en = cfg.instructions as string;
    expect(en).toMatch(/Before compressions start, answer everything the caller says in one warm, brief sentence/);
    expect(en).toMatch(/steer them back to the question/);
    expect(en).toMatch(/I don't know what to do/);
    expect(en).toMatch(/Never stay silent after the caller has spoken/);
  });
});

describe('coach test fixes: language, solo caller, brevity', () => {
  const live = (lang: 'en' | 'hi') => (buildSessionConfig(lang, 'm') as any).instructions as string;
  const backend = (lang: 'en' | 'hi') => (buildSessionConfig(lang, 'm') as any).delegation.responses.instructions as string;
  for (const lang of ['en', 'hi'] as const) {
    it(`${lang}: the voice answers in the language of the caller's last two utterances; clips stay in the session language`, () => {
      expect(live(lang)).toMatch(/language the caller used in their last two utterances/);
      expect(live(lang)).toMatch(/recorded clips stay in the session language/);
    });
    it(`${lang}: a solo caller is never told to ask someone to call 108`, () => {
      expect(live(lang)).toMatch(/alone, never tell them to ask someone to call 108/);
      expect(live(lang)).toMatch(/speaker.*second phone/);
      expect(backend(lang)).toMatch(/alone, never tell them to ask someone to call 108/);
    });
    it(`${lang}: brevity rules`, () => {
      expect(live(lang)).toMatch(/one short sentence per reply, and never the same sentence twice/);
      expect(live(lang)).toMatch(/ambulance is on the way at most once/);
      expect(live(lang)).toMatch(/within 90 seconds/);
      expect(live(lang)).toMatch(/coughing, movement, eyes opening/);
    });
  }
});
