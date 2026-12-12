# Naadi walkthrough: video script

About 3 minutes. One short live segment on a real phone proves the listening is real; the rest is the five-pane `/demo` screen on a laptop, which runs one rescue end to end the same way every time.

Record on the deployed https address. Use **Practice** on the phone so no real alert is raised. Do not deploy while recording: a deploy restarts the server and logs the console out.

Every claim below is something the app does today. The responder, ambulance and hospital sides are simulated; say so once, out loud, when they first appear. Do not add lines about features that are not built.

---

## 0:00 to 0:20 · The problem

**On screen:** the Naadi home screen on a phone, the 110 mark pulsing.

**Say:**
> When someone collapses at home in India, the family's first call is 108. The ambulance takes time. In those minutes, chest compressions are what keep blood moving to the brain, and almost nobody in the room knows how. And everyone who could help, the operator, a nurse next door, the crew, the hospital, is working blind.

## 0:20 to 0:50 · The coach listens, for real

**On screen:** the phone. Tap **Practice on a pillow** and answer out loud.

1. Say *"அவர் மூச்சு விடவில்லை"* or *"साँस नहीं ले रहे"*. Show the language chip switch from **Auto** to the language you spoke.
2. Answer the breathing question with no. Tap **Hands ready** and push on the pillow for a few beats.

**Say:**
> Naadi is a CPR coach you open and put on the floor. It listens in eight Indian languages, mixed speech included, and answers in yours. The beat is not AI: it's an audio clock at 110 a minute, tested on a simulated ten-minute clock to stay within ten milliseconds. AI listens. It never decides when you stop.

## 0:50 to 2:20 · One voice, the whole rescue network

**On screen:** the laptop at `/demo` (no PIN), **Operator autopilot** ticked. Press **Start demo**, then tap the speaker on the phone pane to turn on sound.

**Say, as the run starts:**
> This is one rescue, five screens. The phone on the left is the real coach. The family's lines are a fixed Tamil script played into it in place of a microphone, so the run is the same every time. The responder, ambulance and hospital sides are simulated.

Then follow the run. Things happen in this order; talk over each as it lands.

1. **Family:** *"அப்பா மூச்சு விடல"*, "Dad isn't breathing". The 108 desk shows it in Tamil with English under it, and the status reads *Not breathing normally*.
2. **CPR starts.** The beat runs on the phone pane and the desk timer starts.
   > The operator sees the call live, in English, and a copilot suggests the next step.
3. **Copilot, approved three times:** dispatch the ambulance, alert trained responders nearby, pre-alert the hospital.
   > The copilot only suggests. Each of these is a person pressing Approve. Here an autopilot presses it for the demo.
4. **Responders:** four nearby get the alert. One declines; Priya, a nurse 412 metres away, accepts. The phone shows her with her ETA, and Naadi tells the family in Tamil that help is coming.
5. **Hospital:** Government General Hospital goes from pre-alerted to *ready*, with a summary built from the timeline.
6. **Family:** *"எனக்கு பயமா இருக்கு"*, "I'm scared". Point at the ambulance pane: the crew reads *"I'm scared"* in English.
   > The family hears reassurance in Tamil, and the beat never pauses.
7. **Family:** *"கை வலிக்குது, முடியல"*, "My arms hurt, I can't". Naadi says switch now if someone can, otherwise keep going.
8. **Ambulance arrives.** The ambulance pane flips to *on scene*.
   > The network can't stop the beat. When the ambulance arrives, Naadi asks the family to confirm. Only the rescuer stops it.

## 2:20 to 2:45 · The handover

**On screen:** the family says *"ஆமாம், ஆம்புலன்ஸ் வந்துடுச்சு"*, "Yes, the ambulance is here". The beat stops and the phone shows the handover with its QR code. The hospital pane fills with the same summary.

**Say:**
> The family sees the handover in Tamil, and the crew and the hospital get the same short summary in English: when the family said they weren't breathing, when CPR guidance started and how long it ran, how often it asked them to switch. Nothing guessed: only what the family told it and how long it coached.

Optionally scan the QR with another phone to show the report page, and point out that it has no location on it.

## 2:45 to 3:00 · Close

**On screen:** the GitHub repo README, then the live link.

**Say:**
> It's open source, runs with one `docker compose up`, and still works with no keys at all. Naadi. One voice, an entire rescue network. Nobody has to know CPR. They just have to listen.

---

## Recording checklist

- No deploys during the recording session
- Phone: deployed https link, sound on, brightness up, Practice mode
- Laptop: `/demo` open before you start (no PIN); Operator autopilot ticked; browser at 100% zoom on a 1440-wide window or larger so all five panes fit
- Press **Restart** for a clean take; one run takes about two minutes
- Tap the speaker on the phone pane after each Start or Restart, or the coach is silent
- One take per section is fine; cut between them
