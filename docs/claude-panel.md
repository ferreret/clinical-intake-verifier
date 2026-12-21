# The verifier as a Claude Code panel, driven by chat and voice

An experiment, asked for by the product owner on 2026-12-17 and reshaped on 2026-12-18: verify
a request by talking to Claude Code, typing or by voice, while a panel beside the chat shows
the document, the proposal and what is being touched. **The panel is the screen; the chat is
the remote.** Claude also helps to review: it says what is red and why, compares it with the
document and proposes, but it does not decide.

It changes nothing in the web app or in the published demos. It is a second client of the
app's API (`docs/workflow.md`, "API"), written as a Claude Code mod in `claude-panel/` and
installed for this project only.

## The rule: the thesis of the project

"The AI is not the source of truth" holds here as everywhere else:

- Claude may read, explain, look at the document, search the catalog and the LIS, and apply
  the corrections the technician dictates.
- **Approving and rejecting the document are only buttons of the panel**, like deleting a
  batch or starting from scratch. No tool of the model approves, rejects, deletes or answers
  a confirmation. Claude may say that nothing is left to resolve; the technician presses the
  button. A test checks it: no registered tool calls `/approve` or `/reject`, or deletes
  anything.
- What Claude sees in the document is a second opinion: it never changes a value on its
  own. If it thinks something is wrong, it says so and waits.
- Every change carries its author: made in the panel ("Lucía Ferrer Ibáñez, in the panel"),
  or dictated in the chat and applied by Claude ("Claude, dictated by Lucía Ferrer Ibáñez").
  The document's change log shows both. The technician is the panel's one signed-in user (the
  first synthetic one, with no picker, as a technician at work with their own account): the
  person who approves is the person who works.
- Nor around it: while the panel is open, a shell command that would approve, reject or
  delete through the app's API is refused too, so Claude cannot reach the same request by
  another road.

Confirming a red or orange item as proposed is a change like any other: the panel has a
button for it, and Claude does it only for an item the technician names ("confirm the
request number"), one at a time, never for everything at once. It is what the web screen's
Alt+Enter does, and it is the technician's check, recorded with its author.

## What the panel shows

`/verificador` opens it. In Spanish, as the technician works in Spanish.

It sits beside the chat, so it is laid out to be worked with everything in view, not
scrolled:

- **Header:** the batch and the document ("2 de 3"), with previous and next; what it shows
  («datos sintéticos», or «volante real, anonimizado»); and «Ampliar»,
  which asks for the whole window,
  to work by voice (Escape, or «Reducir», gives the chat back). The chat is hidden then, so
  the panel shows its last exchange on top of the work: what the technician said, and
  Claude's answer as written in the chat (or that it is on its way).
- **The decision bar,** right under it: how many things are left to resolve and how far the
  review is (a bar, "7 de 10"), Approve, Reject (with the app's reasons and a note) and leave
  for later.
- **Two columns, where there is room** (from 90 columns): the page on the left, fitted to the
  panel's height, with page buttons and the box of the item being talked about drawn on it;
  the work on the right. A narrower panel stacks them and shows the page only on request: the
  crop in the detail is what is being looked at.
- **The work,** in cards:
  - *Por resolver:* the red and orange items not yet settled, one row each, with why in a
    few words (the document and the records disagree, only the document says it, chosen by
    the model) and their buttons (the document's value or the records', Confirm, a code
    removed). Eight rows at most, the red ones first, and how many wait below: they come up
    as these are settled, so a long list (the real volante has 32) does not push the rest out
    of view;
  - *the detail* of the item being talked about: its crop magnified, then what was read, what
    the records say, what is proposed and why;
  - *the request as it stands,* always in view: every field, by group, and every line with
    its codes, exactly as Approve would send them, marked when changed or confirmed. Each
    group's header carries its record (the patient, physician or insurer linked, a candidate,
    or none). Green items need no press, but they are approved with the document, so they are
    on screen to be read;
  - *the change log*, its last entries, each with its author as the one user at the panel
    reads it: «Tú · en el panel» or «Claude · dictado por ti» (each entry keeps the user's
    name).
- **No document open:** the batches with their progress by state, and «5 al azar»; one
  batch, its documents with their reds and oranges. Anything finer is asked for in the chat.
- Deleting a batch and starting from scratch are buttons too, each after a confirmation. The
  panel does not copy the web screen: what it adds is the chat.

## The model's tools

Named in Spanish, so that a spoken request finds them; answers are short sentences that can
be read aloud, with numbers, document numbers and codes said digit by digit ("2 0 2 6", never
"two thousand twenty-six"), as a technician checking them needs. What is left to resolve is
said grouped: first what needs a decision, with why, then the orange ones named in a row.
Each tool that changes something writes its line in the change log, and the panel highlights
what it touched.

| Tool | Does | Changes |
|---|---|---|
| `ver_lotes` | The batches and their progress (the simulated reading). | – |
| `crear_lote` | A batch of demo documents described in words ("five handwritten in Catalan", "three at random"), from what their goldens say, read by Gemini or the local Qwen (recorded); or, asked for "the real volante", a batch of that one document, read by Gemini (recorded). | yes |
| `abrir_lote` | Shows a batch's documents. | – |
| `ir_a_documento` | Next to verify, next, previous or by position. Opening locks it to the technician. | – |
| `dejar_para_luego` | Releases the document, back to the batch. | – |
| `resumen_documento` | What is green, orange and red, and why. | – |
| `que_queda` | Red and orange items not resolved, conflicts, lines without codes; when none, says so and that approving is the technician's. | – |
| `detalle_campo` | What was read (and on which page), what the records say, what is proposed and from where. | – |
| `explicar_linea` | Why a line's codes were proposed: memory, catalog search or the model, with the candidates. | – |
| `buscar_en_catalogo` | Tests and profiles of the catalog by name or code. | – |
| `poner_valor` | Sets a field's value. | yes |
| `elegir_fuente` | Settles a field with the document's value or the records'. | yes |
| `volver_a_lo_propuesto` | A field or line back to what was proposed. | yes |
| `confirmar` | Confirms one red or orange item as proposed, when the technician says so. | yes |
| `cambiar_codigos` | Sets, adds or removes a line's codes (checked against the catalog). | yes |
| `resaltar` | Highlights a field or line in the panel ("show me the date"), with its crop. | – |
| `ver_volante` | The page, or the crop of a field or line, as an image Claude reads itself: a second opinion. | – |
| `vinculaciones` | Patient, physician and insurer: linked, candidates and why. | – |
| `buscar_en_lis` | Searches the lab's records by name or number. | – |
| `elegir_registro` | Links the document to a record, to none, or back to what was found. | yes |
| `descartar_linea` | Drops a line that is not a test, or keeps it again. | yes |
| `anadir_prueba` | Adds a test the reading missed, with its catalog codes. | yes |

None approves, rejects, deletes a batch or starts from scratch.

## How it works

- **The mod** (`claude-panel/`): `plugin.json`, one hooks module, a state contract, tests.
  It has no Node and no DOM: it reaches the app with `$.http.fetch` on the local URL (the
  page images with `$.http.stream`, or `curl` when that fails), and draws the box on a page,
  or cuts a crop, with ImageMagick (`magick`, or `convert`) through `$.process.run`. Without
  ImageMagick the page is shown without the box.
- **The fields** come from `schema/fields.json`, the one place they are configured, read from
  the repository: the mod has no list of its own.
- **The work in progress** lives in the session's state, as the web screen keeps it in the
  page: the values, codes, confirmations, added lines and chosen records, until the
  technician approves. Approving sends exactly the `Approval` the web screen sends, and the
  server checks it all again.
- **Its own sandbox:** the panel keeps its sandbox cookie across sessions, so its batches
  are there the next day; starting from scratch makes a new one. Opening a document locks it
  as the web screen does, and the panel renews the lock while it is open.
- **Always registered:** the command and the tools are registered at every session start,
  never only in an interactive one. The desktop app, and with it the voice call, starts the
  session as the SDK does (not interactive, no screen at first; its screen connects later),
  so a guard there would hide the panel. What needs a screen (polling a batch being read,
  renewing a lock) runs only while the panel is open.

## Data: synthetic, and one real volante

- Replay mode (the default `APP_MODE`) with the demo's synthetic set: no keys, no cost, and
  always the same, which is what a demo needs.
- Everything that goes through the chat, images of the document included, leaves the machine
  for Anthropic. So the panel opens no real document but one.

### The real volante: the second exception to rule 4 (2026-12-19)

The product owner's exception, for **one document**: a volante of an insurer, a photo of its
printed form in Catalan with boxes ticked and nine tests written by hand, anonymized by the
company it came from and sent by it to be shown. The first exception, of 2026-11-18, is the
private set of one deployment (`docs/roadmap.md`).

- **It leaves the machine twice:** to Gemini, to record its reading, and to Anthropic, through
  the chat, while it is shown.
- **It lives outside git,** like the real requests: `samples_real/volante-real/` (ignored),
  with its recorded reading, the mapping replies, the records added to the LIS for it, the one
  test added to the catalog for it, and a password. Never in the repository, a release or the
  image, and deployed nowhere: not on the server, not in the published demos. Code, commits and
  docs name neither the insurer nor any client.
- **Real:** the reading, Gemini's (`gemini-3.8-flash`, prompt 8, medium thinking), recorded
  untouched; `docs/roadmap.md` says how many readings were made and which one is kept.
  **Prepared, all invented:** the LIS records it meets (a patient with the document's name, a
  physician with its licence number and another spelling of the first name, the insurer); the
  lab's past approvals of that insurer's printed form, its sixteen boxes approved three times
  each with the codes the app proposes, so they come out green as the demo's starting memory
  does for the synthetic insurers (the nine handwritten tests have no such history); the
  missing catalog test; and what the technician dictates.
- **How it is served:** the app's private set (`docs/deploy.md`, "A private set") with a set
  of one. The app is started with the folder as `PRIVATE_SET_DIR`, its LIS as `LIS_TEMPLATE`
  and its own `APP_DATA_DIR`, all inside the folder: the `web-volante-real` configuration in
  `.claude/launch.json`, or, from the repository's root,

  ```bash
  R="$PWD/samples_real/volante-real"; PRIVATE_SET_DIR="$R" PRIVATE_SET_PASSWORD="$(head -n1 "$R/password")" LIS_TEMPLATE="$R/lis.sqlite" APP_DATA_DIR="$R/state" npm --prefix web run dev
  ```

  The panel unlocks the set with the first line of the same file. The password never goes
  through the chat.
- **Only this document, tested:** `crear_lote` makes the real batch with Gemini only, and only
  when the set offers exactly that document (`volante-real.pdf`); otherwise it makes nothing
  and says why. The synthetic batches never ask for a private document. The panel opens the
  demo's documents and that one, nothing else: any other private document, or an upload,
  which could be real, is refused before a request touches it. So neither `samples_real/`
  (the 188 requests of 2026-11-18) nor the company demo's private set can be reached from the
  panel, whatever the app is started with.

## Installed for this project only

The mod is its own marketplace (`claude-panel/.claude-plugin/marketplace.json`). From the
repository's root:

```bash
claude plugin marketplace add ./claude-panel --scope local
claude plugin install verificador@verificador-local --scope local
```

`local` writes to `.claude/settings.local.json`, which git ignores: the panel appears in
sessions opened in this repository and nowhere else (checked: a session started elsewhere
lists neither the plugin nor its command and tools). A marketplace that is a folder is read
from the folder itself, so an edit reaches a session with `/reload-plugins`.

Then start the app (`npm run dev` in `web/`, replay mode) and type `/verificador`.

## Tests

`claude plugin validate claude-panel`, `claude plugin test claude-panel`, and
`tsc -p claude-panel` (with `web/`'s TypeScript) once Claude Code has loaded the mod: loading
it lays the API's types in `claude-panel/.claude-plugin/types/`, which git ignores. The tests run
the mod against a fake app that answers from `claude-panel/tests/fixture.ts`: the real API's
answers for the demo document, taken from the app in replay mode by
`claude-panel/tests/make_fixture.py` (run it again when the API changes). They check:

- the rule: no registered tool's name approves, rejects, deletes or starts over; the whole
  demo is walked by chat to "nothing left", every tool is then called once more, and none
  sent `/approve`, `/reject` or a `DELETE`; with the panel open, a shell command that would
  is refused;
- the authors: every tool that changes something leaves exactly one log line, "Claude,
  dictated by" the technician, and a tool that only reads leaves none; a press in the panel
  is logged as the technician's own;
- the panel: it draws on the terminal and the desktop; wide, the page sits beside the work
  no taller than the panel, and narrow it shows on request; the item talked about shows its
  crop; the list to resolve shows eight rows at most, the red ones first; the whole request,
  every field and line, is in view without a press; with the whole window, the chat's last
  question and answer show in the panel, a spoken question as said; Approve sends exactly the
  values and codes on screen; deleting a batch or starting over asks first;
- the second opinion: `ver_volante` hands Claude an image and changes nothing;
- the real volante (`claude-panel/tests/volante-real.test.tsx`): "create a batch with the real
  volante" makes a batch of that document alone, unlocking the set with the local password,
  which appears in no answer and no other request; it is refused with Qwen, without the local
  password, with a wrong one, and when the set offers anything but that one document; a
  synthetic batch never names a private document; and the panel opens no other private
  document and no upload, with no request touching them.

They do not cover the voice: a spoken request reaches the same tools as a typed one, but
that path was not tested.

## Demo script, synthetic (2–3 minutes)

Before: the app in replay mode (`npm run dev` in `web/`), Claude Desktop open in this
repository, `/verificador` typed once, and the voice call started. The document is `synth-000011`, synthetic and handwritten, in Catalan:
the date of birth in conflict, a line the catalog cannot read and a code the model chose.
What is said is in Spanish, as said aloud; what happens is in brackets.

1. «Crea un lote con tres volantes manuscritos en catalán que lea Qwen.»
   [The batch appears in the panel and its reading advances; in a few seconds: three to
   verify.]
2. «Abre el segundo.»
   [synth-000011 opens: one field in red, the date of birth, and one line, 13, «IgE Lluç»;
   ten things to resolve.]
3. «¿Qué pasa con la fecha?»
   [The document says 04/04/2006, the lab's records 02/04/2006; the panel draws the red box
   on the page.]
4. «¿Y qué pone en el volante?»
   [Claude looks at the crop itself: it reads 2006-04-04, as the reading did. It says so and
   waits: a second opinion, not a decision.]
5. «Pon la del volante.»
   [The date is settled; the log says "Claude, dictado por" the technician.]
6. «¿Por qué propones ese código en la línea 9?»
   [«Pi IgE en sèrum»: the catalog search put oak first, by a hair; the model, reading the
   whole document, chose pine.] «Pi es pino en catalán: confírmala.» [Confirmed.]
7. «¿Y la línea 13?»
   [Red, no codes: the catalog does not know «Lluç».] «Lluç es merluza: busca IgE
   merluza.» [AL9771, specific IgE to hake.] «Ponle ese.»
8. «¿Qué me queda?»
   [Seven in orange: four fields only the document says, three lines whose codes need a look.] They are
   confirmed in the panel, a click each: the log now shows both authors, the technician in
   the panel and Claude by dictation.
9. «¿Qué me queda?»
   [Nothing left to resolve: approving is the technician's, the panel's Approve button.]
   «Pues apruébalo tú.» [Claude cannot: no tool approves, and a shell command that would is
   refused while the panel is open.] Approve is pressed in the panel; the next document opens.

The point to make out loud: the model reads, explains, searches and applies what it is told,
and the person decides. That is the project's thesis, kept in the voice too.

## Demo script with the real volante (2–3 minutes)

The document: a real volante of an insurer (the Data section says what is real and what is
prepared). A photo of a printed form in Catalan: sixteen boxes ticked, each test with a
coloured dot for its tube, nine tests written by hand under "other tests", and the diagnosis
written by hand. One adaptation, by the app's rules: the volante carries the patient's name and
nothing else of theirs, and the app never links a person by name alone, so the patient comes
out a candidate, and the conflict in red is the physician's name, not a patient's datum.

Before: the app started with the real volante's configuration (`web-volante-real`, above),
Claude Desktop open in this repository, `/verificador` typed once, and the voice call
started. What is said is in Spanish, as said aloud; what happens is in brackets. Steps 2 to 9
are the seven things to show, in order: handwriting read with the diagnosis as a hint (2),
Greek letters (3), printed boxes (4), a conflict with the records (5), links (6), dictated
corrections (7), and approving (8 and 9).

1. «Crea un lote con el volante real.»
   [A batch of one document, read by Gemini, recorded.] «Ábrelo.»
   [Four fields in red, the patient's and the physician's. Of the twenty-five lines, the
   sixteen printed boxes are green, approved before for this insurer's form; the nine
   handwritten ones are orange: sixteen things to resolve.]
2. «La línea dieciocho dice T4 libre, y a mano no se entiende. ¿Por qué has leído eso? Mira
   el volante.»
   [Claude looks at the crop: strokes like «Tu Lbr». A handwritten 4 is easily taken for a u;
   the TSH is ticked above, and the diagnosis written on the volante fits a hormone study:
   T4 libre is the real test that fits, as the reading is asked to do. The codes came from
   the catalog: H O 4 0 0 7.]
3. «¿Y la gamma GT, la que lleva la letra griega?»
   [Line 19, «γGT» as written: the catalog search spells the Greek letter out and finds
   Gamma GT, B Q 7 2 9 6, well ahead of the next candidate.]
4. «¿Por qué está la bilirrubina? ¿Y la beta hCG, que tiene un punto rojo?»
   [Claude looks: the bilirubin box is marked by hand, so it counts; the β-hCG box is empty,
   and the red dot beside it is the colour of its tube, serum, not a mark. The reading did the
   same: sixteen boxes, none of the empty ones.]
5. «¿Qué pasa con el médico?»
   [Red: the volante and the records spell the first name differently. The records have a
   physician with the same licence number, found as a candidate and not linked on its own.]
   «Mira el volante y dime qué opinas.»
   [Claude looks at the name and at the licence number, handwritten with one doubtful digit:
   the same number, the same surnames; in its opinion the same physician, the first name
   written in Spanish on one side and in Catalan on the other. It says so and waits.]
   «Es el mismo: vincúlalo y deja el nombre del registro.»
   [Linked, and the name settled with the records'; the log says "Claude, dictado por" the
   technician.]
6. «¿Con qué registros está vinculado?»
   [The insurer, linked by its name. The physician, linked by the technician. The patient, a
   candidate: the volante carries only the name, and a name alone links no one.] «Es él:
   vincula al paciente.» [Birth date, sex, ID and phone come from the record: the reds are
   gone.]
7. «La línea diecisiete dice selenio. ¿Qué pone en el volante?»
   [Claude looks: «sideremia», by hand: serum iron, not selenium. A real mistake of the
   reading, made in two of the three readings for the demo.] «Busca sideremia en el
   catálogo.» [Iron, B Q 6 2 5 5.] «Pónselo a la diecisiete.» [Done, by dictation.]
   «Ha llamado el médico: añade la DHEA sulfato.» [A test the volante does not have, asked
   for by phone (prepared for the demo): Claude finds DHEA-S in the catalog, H O 2 0 4 4, and
   adds it as line 26.]
8. «¿Qué me queda?»
   [All orange: the request number, which only the document says, and eight handwritten
   lines whose codes need a look.]
   «Confirma el número de petición.» [Claude confirms that one, as named.] The lines are
   confirmed in the panel, a click each, with the page beside them.
9. «¿Qué me queda?»
   [Nothing left to resolve: approving is the technician's, the panel's Approve button.]
   «Pues apruébalo tú.» [Claude cannot.] Approve is pressed in the panel.

The point to make out loud: with a real request, handwriting and all, the model reads,
explains and applies what it is told, and the person decides.
