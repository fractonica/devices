# ASK-1: ask somebody something, on any screen

> Carried on in [SCREEN-1](screen-s1.md) (2026-12-24), together with the phones' screen. The parts below hold; names and stages are as there.
>
> **Built as part of SCREEN-1** (approved 2026-12-24). Asked for by the owner the same day: "For browser based devices we should be able to
> display widgets on the fly, so an agent could very quickly create interactive visuals with inputs, graphs, infographic,
> etc. Basically we need a toolbox to display complex UI without rebuilding the app. Here's a scenario - I should be able
> to instruct an agent to create as device X to answer certain question, take a quiz or upload a photo/video/audio. It
> should be able to build UI on the fly - present it on said device, collect input and report back".
> It stands on [WEB-1](web-device-w1.md). *Inferred* marks what was neither read in the code nor tried. The pictures are
> drawings with made-up content, in the page's real colours and type.

## 1. What you get

You say to an agent: *"Ask the tablet in the kitchen what we should cook, and let them add a photo of the fridge."*

1. The agent writes a short description of what to ask. No code, no build.
2. The hub checks it and puts it on the tablet, with a sound.
3. Somebody answers there. The agent gets the answers, and the photo as a file.

![A question, a quiz, a photo, a voice answer, a form, an infographic](ask-a1/parts.png)

## 2. The idea in one picture

```
 agent ──ask_send──▶ hub ──show──▶ the screen
   ▲                  │ keeps it      │ draws it, somebody answers
   └────ask_wait──────┤◀──answers, photos, films, sound──┘
```

What the agent sends for the first two pictures:

```json
{ "title": "Dinner",
  "pages": [
    { "parts": [
      { "choice": "cook", "ask": "What shall we cook tonight?", "many": true, "other": true,
        "options": ["Mushroom risotto", "Lentil soup", "Fish tacos", "Leftovers"] } ] },
    { "parts": [
      { "choice": "planet", "ask": "Which planet has the shortest day?", "right": "Jupiter",
        "options": ["Mercury", "Jupiter", "Mars", "Neptune"],
        "because": "It turns once in under ten hours, faster than any other planet." } ] } ] }
```

And what it gets:

```json
{ "ask_id": "a_7f3c", "state": "answered", "device": "kitchen",
  "answers": { "cook": ["Mushroom risotto", "Fish tacos"], "planet": "Jupiter" },
  "quiz": { "right": 1, "of": 1 } }
```

## 3. Decisions

**D1. A box of parts, not code.** An agent picks parts and fills them in. The page knows how to draw each one, for a phone
and for a tablet. So it is quick to write, looks right every time, and cannot break the page. What is wrong with a
description is said at once, with the place: `pages[0].parts[2].options: at least 2`.

| To show | |
|---|---|
| `title`, `text` | headings, paragraphs, lists, links |
| `image`, `video`, `sound` | a file, or an entry of the Feed |
| `value` | one large figure, with what it means |
| `chart` | lines, columns, bars, dots, parts of a whole; up to 4 series, with a legend and the exact value under your finger |
| `table`, `steps` | rows; a numbered list of things to do |
| `drawing` | an SVG the agent drew: a diagram, a map, an infographic of any kind |
| `view` | a camera, a microphone or the values of a board, live |

| To ask | You get |
|---|---|
| `choice` | one or many of a list, with pictures if wanted, and "something else" |
| `words` | a line or a longer text |
| `number`, `scale` | a number with − and +, a slider, or 1 to 5 |
| `order` | the list in the order somebody dragged it into |
| `photo`, `video`, `audio`, `file` | taken now or picked from the device; one or several |
| `point` | a place tapped on a picture ("where does it leak?") |
| `sketch` | something drawn with a finger, on white or over a picture |
| `buttons` | big buttons that answer and finish at once: YES, NO |

Parts stand under one another; `row` puts them side by side where there is room. Pages come one after another. A page can
depend on an earlier answer: `"if": { "cook": "Something else" }`.

**D2. And a way out: your own page can answer too.** When the parts are not enough, the agent sends HTML. It gets three words:
`fractonica.answer({…})` finishes the ask, `fractonica.say(…)` tells the agent something on the way, `fractonica.on(…)` hears
from it. A photo in the answer goes up like any other. It runs in the closed frame WEB-1 has, so it cannot read the
device's token or its camera. The page's colours and type are given to it, so it can look at home. Its size is given to it too, before its own code
runs: in Chrome such a page sometimes finds itself 0 by 0 while it loads (seen on 2026-12-23).
This is D5 of WEB-1, which was planned for its stage C.

**D3. The hub keeps the ask, not the agent.** An answer can take a minute or a day. So:

| Op | `fr` | |
|---|---|---|
| `ask_send` | `fr ask kitchen dinner.json` | checks it, puts it up, answers with its id. With `wait_s` it also waits |
| `ask_wait` | `fr ask wait a_7f3c` | waits for the answer; can be called again, by another agent too |
| `ask_get`, `ask_list` | `fr ask get`, `fr ask ls` | what was asked, what came back |
| `ask_end` | `fr ask end` | takes it off the screen |
| `ask_remove` | `fr ask rm` | deletes it with its files |

A question in one line needs no file: `fr ask kitchen "Dinner?" --options "soup,pizza"`. An ask outlives a restart of the
hub, a reload of the page and the agent's session. Each is also an MCP tool, so any agent that has your hub has them.

**D4. How an ask ends:** `answered`; `declined` (NOT NOW was pressed); `expired` (the time you gave is over); `ended` (you took it off). Half an
answer is never lost: what was filled in so far comes with each of them, marked as unfinished.

**D5. An ask lies on top.** Somebody halfway through a quiz should not lose it because a flow shows a photo. So whatever is
sent to the screen meanwhile goes under the ask, and is there when it ends. A second ask waits its turn.

**D6. A quiz is judged by the hub.** The right answers are not sent to the screen before the question is answered. The agent chooses:
say it after each question, at the end, or only to the agent.

**D7. Where answers go.** Files are kept by the hub with the ask, and the agent gets their paths. Everything goes after 30 days, or with
`ask_remove`. **Nothing enters your Feed by itself**; with `"feed": true` an answered ask becomes one entry with its photos.
Events and logs say only *that* an answer came, never what it was.

**D8. Who asks is on the screen.** "FROM CLAUDE", the name the agent gives. It is a claim, not a proof: whoever can use your hub can
write any name there. Links open only after a press that shows where they lead.

**D9. One description for every screen, later.** Nothing in it is about browsers. The iPhone app can draw the same parts itself, and a board
with a touch display can take a `choice` of four.

**D10. What `https` changes here** (built the same day: WEB-1 §9). A phone's own camera opens from a plain page too, by the browser's file button. A camera
picture live in the page (computers), and recording sound, need `https`.

## 4. Stages

| Stage | What | Then you can |
|---|---|---|
| **1** | all parts of D1 but `view`; your own page answering (D2); the six ops, `fr ask`, a skill for agents; answers, files, quiz | your scenario, whole: a question, a quiz, a photo, film or sound from device X, reported back |
| **2** | panels that stay and move: `ask_update` changes a part while it is on the screen, a chart grows, a value or a `view` follows a board by itself; each touch is told to the agent, or goes straight to a board; `preview`: the agent gets a picture of what it made before anybody sees it | the greenhouse below |
| **3** | the flow block `ask` ("water the plants?" at each Helion's ascent, and go on with the answer); several devices at once; asks saved by name; the iPhone app | ask without an agent, ask on your phone |

![A panel with a chart, a slider, a switch, a table and a button](ask-a1/panel.png)

**Done when** (stage 1), with a real tablet and a real agent: a question answered in under a minute from the moment you
say it; a quiz of eight with its result; a photo, a film and a voice answer that the agent then describes; the hub
restarted in the middle and nothing lost.

## 5. Risks

| Risk | What is done |
|---|---|
| Agents write descriptions that are nearly right | exact errors with the place and a correct example; one skill with ten examples; the parts' fields read like words |
| Too many parts make a toolbox nobody learns | each does one thing; an agent needs `choice`, `words` and `photo` for most asks |
| Large films over Wi-Fi | sent as they are, with progress on the screen; sending goes on after a broken connection from the start of that file |
| A phone that is locked shows nothing | a web page cannot wake it. The hub says the device is away; the ask appears when it is opened. The iPhone app (stage 3) can notify |
| Somebody else's agent asks for something private | D8 names the asker; NOT NOW is always there; it is your hub and your network |
| Text from a stranger's answer steers the agent | answers are marked as data for the agent, never as instructions |

## 6. Size

The parts are data in `packages/protocol` beside the flows' blocks, checked by the same code everywhere. New: a folder
`packages/hub/src/asks/`, the drawing in `packages/device-page`, seven routes and ops in all. No firmware. The registry
changes, so the hubs restart once.
