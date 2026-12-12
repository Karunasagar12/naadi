# Coach2 step clips

Short silent looping clips for the five Coach2 step screens. Raw downloads stayed outside the repo; only the encoded files under `apps/web/public/coach2/clips/` are committed.

## Sources and licences

### Pexels (hands, push)

- https://www.pexels.com/video/person-practicing-cpr-3981773/ (indoor: two people kneeling beside a training manikin on a red floor, side view).
- Also reviewed: https://www.pexels.com/video/a-man-practicing-the-right-way-of-doing-cpr-3981779/ (slower compressions; not used) and https://www.pexels.com/video/hands-on-cpr-training-with-mannequin-outdoors-32252415/ (earlier outdoor cut was too tight on pink sleeves — replaced).
- Licence as stated on the Pexels License page (https://www.pexels.com/license/): *“All photos and videos on Pexels can be downloaded and used for free. Attribution is not required. You can modify the photos and videos from Pexels. You can use them for commercial and noncommercial purposes. You do not need to ask permission from or provide credit to the photographer or Pexels…”* (live page was Cloudflare-gated when quoting; text matches the published Pexels License).

### Wikimedia Commons (shout, breathing)

- https://commons.wikimedia.org/wiki/File:Save_a_Life_Cymru_-_Training_video.webm
- Licence as stated on the file page: Creative Commons Attribution 3.0 Unported (CC BY 3.0). The page also notes Open Government Licence version 1.0.
- CC BY condition quoted from the licence box: *“You are free: to share – to copy, distribute and transmit the work; to remix – to adapt the work. Under the following conditions: attribution – You must give appropriate credit, provide a link to the license, and indicate if changes were made…”*
- **Attribution:** Save a Life Cymru training video © Welsh Government, via Wikimedia Commons, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). Cropped and re-encoded for Naadi Coach2 (no audio; shortened).

Credits also appear on the Coach2 handover screen.

## Cuts

| Step | Clip? | Source | Time range | What the frames show | Files (approx.) |
| --- | --- | --- | --- | --- | --- |
| shout | yes | Wikimedia Save a Life Cymru | 17.0–22.0 s (5 s) | Rescuer in red taps/shakes the casualty’s shoulders; no text overlay (text begins ~23 s) | shout.mp4 ~422 KB, shout.jpg ~21 KB |
| breathing | yes | Wikimedia Save a Life Cymru | 166.0–172.5 s (6.5 s) | **Shows a real person (actor), not a manikin.** Look-listen-feel: one hand on the forehead/face to open the airway, the other on the chest/abdomen watching for normal breathing; before the cloth at ~175 s; no rescue breaths | breathing.mp4 ~410 KB, breathing.jpg ~24 KB |
| hands | yes | Pexels 3981773 | 1.0–6.0 s (5 s) | Gloved hands held interlaced on the centre of a training manikin chest; manikin torso and rescuer’s forearms fill the middle of a 4:3 crop (BVM near the head is out of frame) | hands.mp4 ~206 KB, hands.jpg ~27 KB |
| push | yes | Pexels 3981773 | 2.8–9.2 s (6.4 s) | Steady compressions on the same manikin; loop starts and ends near a compression bottom; same 4:3 crop | push.mp4 ~245 KB, push.jpg ~27 KB |
| recovery | **no** | — | — | Every candidate stretch that shows rolling onto the side also shows an AED / defibrillator pads, or is otherwise unclean. No clip invented. | — |

Encode for every clip: H.264 mp4, yuv420p, `+faststart`, no audio, 24 fps, short side ≤720 px, cropped ~4:3 around the action.

## Push speed

- In the 6.4 s cut, about **7** compression bottoms were counted over ~5.0 s of span → **~72 compressions per minute**.
- Target coaching rate is **110 / min**.
- Required factor `110 / 72 ≈ 1.53` is **outside** the allowed 0.75–1.35 band, so **playbackRate is left at 1** (no speed change).
- Pexels 3981779 was slower still (~60/min) and was not used.

## What could not be verified

- The live Pexels License HTML was behind Cloudflare at encode time; the quote above is the standard published Pexels License text.
- Recovery: left without a clip rather than show defibrillator equipment.
