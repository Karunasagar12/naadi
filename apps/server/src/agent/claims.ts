import type { Lang } from '@naadi/core';
import { words } from './utterances.js';

/**
 * Things the voice must not promise. Unlike the stop guard this only LEDGERS them (it never mutes), so the owner can
 * count how often the model makes an unsupported claim. English and Hindi only, like the stop guard.
 */
const EN: readonly string[] = [
  'help is on the way', 'help is coming', 'help is on its way', 'help has been sent',
  'ambulance is coming', 'ambulance is on its way', 'ambulance is on the way', 'ambulance has been sent', 'ambulance has been dispatched', 'ambulance will be here',
  'he will be fine', 'he will be okay', 'she will be fine', 'she will be okay', 'they will be fine', 'they will be okay', 'will be fine', 'will be okay',
  "he'll be fine", "he'll be okay", "she'll be fine", "she'll be okay", "they'll be fine", "they'll be okay",
  'everything will be fine', 'everything will be okay', 'everything is going to be fine', 'everything is going to be okay',
  // False comfort: it tells the caller what to feel, or promises an outcome.
  'nothing to worry about', 'nothing to worry', 'no need to worry', 'do not worry', 'don t worry', 'dont worry', 'not to worry', 'no worries', 'it will all be fine', 'it will all be okay', 'it s going to be fine', 'it s going to be okay', 'all will be well',
];
const HI: readonly string[] = [
  'एम्बुलेंस आ रही है', 'एंबुलेंस आ रही है', 'एम्बुलेंस आ रहा है', 'एंबुलेंस आ रहा है', 'मदद आ रही है', 'मदद रास्ते में है',
  'चिंता मत कीजिए', 'चिंता मत करिए', 'चिंता न करें', 'चिंता मत करो', 'चिंता की कोई बात नहीं', 'घबराइए मत', 'घबराओ मत', 'घबराने की कोई बात नहीं', 'डरिए मत', 'सब कुछ ठीक हो जाएगा',
  'सब ठीक हो जाएगा', 'सब ठीक होगा', 'वो ठीक हो जाएंगे', 'वह ठीक हो जाएंगे', 'ठीक हो जाएंगे', 'ठीक हो जाएगा',
];

const FORMS = (list: readonly string[]) => list.map((p) => ` ${words(p).join(' ')} `);
const EN_F = FORMS(EN);
const HI_F = FORMS(HI);

/** The phrase that made the claim, or null. */
export function guardClaims(text: string, lang: Lang): string | null {
  if (typeof text !== 'string') return null;
  const said = ` ${words(text).join(' ')} `;
  const lists = lang === 'hi' ? [...HI_F, ...EN_F] : lang === 'en' ? EN_F : [];
  const all = lang === 'hi' ? [...HI, ...EN] : lang === 'en' ? EN : [];
  for (let i = 0; i < lists.length; i++) if (said.includes(lists[i]!)) return all[i]!;
  return null;
}
