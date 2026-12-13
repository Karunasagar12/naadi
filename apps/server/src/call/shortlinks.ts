import { randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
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
  private writeH: ReturnType<typeof setTimeout> | null = null;

  /**
   * With a `file`, codes are written beside the incidents and read back at start, so a link survives a restart or a
   * deploy (the file holds the same secrets the incidents file already holds: the data directory is private).
   * `keep` drops codes whose incident is gone when they are read back.
   */
  constructor(
    private readonly max = 20_000,
    private readonly file?: string,
    keep?: (incidentId: string) => boolean,
  ) {
    if (file && existsSync(file)) {
      try {
        const rows = JSON.parse(readFileSync(file, 'utf8'));
        if (Array.isArray(rows)) {
          for (const r of rows) {
            if (Array.isArray(r) && typeof r[0] === 'string' && CODE_RE.test(r[0]) && r[1] && typeof r[1].incidentId === 'string' && typeof r[1].token === 'string' && (!keep || keep(r[1].incidentId)))
              this.map.set(r[0], { incidentId: r[1].incidentId, token: r[1].token, lang: r[1].lang });
          }
        }
      } catch {
        /* an unreadable file is an empty one: links already sent stop working, nothing else breaks */
      }
    }
  }

  private persist(): void {
    if (!this.file || this.writeH) return;
    this.writeH = setTimeout(() => this.flush(), 100);
    this.writeH.unref?.();
  }

  /** Writes the codes now (atomically). */
  flush(): void {
    if (this.writeH) clearTimeout(this.writeH);
    this.writeH = null;
    if (!this.file) return;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify([...this.map.entries()]), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch {
      /* a failed write must never break a call: the codes stay in memory */
    }
  }

  make(t: Target): string {
    for (;;) {
      let code = '';
      for (let i = 0; i < CODE_LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
      if (this.map.has(code)) continue;
      if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value!);
      this.map.set(code, t);
      this.persist();
      return code;
    }
  }

  get(code: string): Target | undefined {
    return CODE_RE.test(code) ? this.map.get(code) : undefined;
  }

  drop(code: string): void {
    this.map.delete(code);
    this.persist();
  }
}
