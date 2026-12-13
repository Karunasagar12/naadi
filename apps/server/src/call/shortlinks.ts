import { randomInt } from 'node:crypto';
import type { Lang } from '@naadi/core';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/** 8 symbols of 62 (about 47.6 bits): not guessable inside an incident's life behind the route's rate limit. */
export const CODE_LENGTH = 8;
export const CODE_RE = /^[A-Za-z0-9]{8}$/;

interface Target {
  incidentId: string;
  token: string;
  lang: Lang;
}

/**
 * The text message carries a short address, `/c/<code>`, never the incident token or a query string: a long tokenised
 * link in a long message was dropped by the carrier. A code is made by the server for one call, lives in memory only,
 * and is good for the life of its incident (the route checks the incident still exists). Never logged.
 */
export class ShortLinks {
  private readonly map = new Map<string, Target>();
  constructor(private readonly max = 20_000) {}

  make(t: Target): string {
    for (;;) {
      let code = '';
      for (let i = 0; i < CODE_LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
      if (this.map.has(code)) continue;
      if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value!);
      this.map.set(code, t);
      return code;
    }
  }

  get(code: string): Target | undefined {
    return CODE_RE.test(code) ? this.map.get(code) : undefined;
  }

  drop(code: string): void {
    this.map.delete(code);
  }
}
