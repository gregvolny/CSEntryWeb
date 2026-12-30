# Applications made for the tests

Small data entry applications, with their sources. The sample applications of
`storage/applications` do not use everything that CSEntry Web has to answer for, and nothing in them
goes wrong in the ways that some tests need.

| What a test needs | The application |
|---|---|
| A case that is entered and saved quickly; an engine that fails when the test wants it to | [Keep](#keep) |
| Each kind of field, and each window that logic can show | [Kinds](#kinds) |
| Properties of fields: persistent, protected, hidden, mirror, a form that repeats | [Props](#props) |
| Numbers that count by themselves, values out of range, the question at the end of a case | [Numbers](#numbers) |
| An application that the operator controls; a block; question texts and help of every kind | [Order](#order) |
| Value sets that change, refusals that are only offered on demand, a list out of which several cases are chosen | [Choices](#choices) |
| A roster with as many lines as a field says, lines that logic names, fills in or hides; a value that lasts from case to case | [Lines](#lines) |
| Lines that have labels in two languages, of a record and of an item | [Labels](#labels) |
| Twenty levels; levels that are independent; applications that enter their cases themselves | [Deep20](#deep20), [MainEntry](#mainentry) |
| People and days that logic moves in the middle of its procedures, wherever a test wants it | [Script](#script) |
| Lines that logic moves while the case is open; a form file that logic enters; answers in colors | [Moves](#moves) |
| A form for each person, with a roster on it; cases with a label; boxes and colors on a form | [Days](#days) |
| Long lists of answers, and answers with pictures | [Lists](#lists) |
| Logic that sees every key (`OnKey`, `OnChar`); a userbar with everything that it can have | [Keys](#keys) |
| Rosters that are larger than the form; a decimal comma; from right to left | [Rows and Comma](#rows-and-comma) |
| Two levels | [Levels, LevelsOperator and LevelsIndependent](#levels-levelsoperator-and-levelsindependent) |
| Camera, position, files, settings of the device | [Capture](#capture), [Watch](#watch) |
| What a browser does not have | [Limits](#limits) |
| A synchronization that logic starts | [Sync](#sync) |
| Data that the engine keeps in its memory for a time | [Trail](#trail) |

The tests install what a device gets of an application: the `.pen` file and the `.pff` file that
starts it. The other files are the sources of the `.pen`.

Which tests use an application is best searched for: `grep -rlE "['/]Keep['/]" test` for Keep.

CSEntry 8.1.6 on Windows opens all of these applications but two. It ends when it opens Numbers, because of
the mirror in the roster of that application, and it refuses Days ("Errors reconciling forms file(s) with
data dictionary(s)"), because the group of its last form says that it is a record (`Type=Record`).

## Capture

Each field takes its value from one function of logic that needs the device, before the operator
sees the field, so a test can read in the field what the function gave.

| Field | What its logic calls |
|---|---|
| `VISIT_ID` | Nothing; when it is left, a userbar with one button, **Hello**, is shown. The button runs a function that shows a message. |
| `PHOTO_RESULT` | `Image.takePhoto`: `photo <width> x <height>`, and the picture is saved as `photo.jpg`. |
| `SIGNATURE_RESULT` | `Image.captureSignature`: `signature <width> x <height>`, saved as `signature.png`. |
| `BARCODE_RESULT` | `Barcode.read` |
| `DOCUMENT_RESULT` | `CS.System.selectDocument` |
| `POSITION_RESULT` | `CS.Geolocation.getCurrentPosition` |
| `DEVICE_RESULT` | `getos`, `getlanguage`, `connection`, `getoperatorid` |

The application has question text in two languages (English and French), and its `.pff` names no
operator, so the engine asks for the operator ID when the application opens.

## Choices

| Field | What it is |
|---|---|
| `CH_ID` | The number of the case |
| `CH_AGAIN` | Protected: logic writes the number of the case there, except in the case number 3, where it has forgotten to |
| `INCOME` | A number with two value sets, in which the same code means something else. The case number 2 has the second one. |
| `CONTENT` | Radio buttons, one of them for a refusal. The application shows refusals only when the operator asks for them (`showRefusals: false`). |
| `CHOSEN` | Before the operator sees it, logic shows the cases of an external dictionary (`Places.dcf`) with `selcase … multiple`: the field gets their number and their names. |

## Days

The operator controls the application. The case is known by a text and a number (`DY_AREA`, `DY_ID`),
and as soon as `STREET` has been entered logic gives it a label. The next form comes again for each of up
to three persons:

| Field | What it is |
|---|---|
| `D_NAME` | The name. An empty one says that there is nobody else. |
| `D_HOURS` | A roster of up to four days: an item that repeats, in a record that repeats |
| `D_SUM` | Protected: logic writes the sum of the hours |

`DaysOf(person)` gives a page the hours as logic knows them, and `MovePeople(what, person, other)` lets
logic delete, insert, sort or exchange the persons (`what` is "delete", "insert", "sort" or "swap").

## Deep20

Three applications of CSPro-DS (`ds/tests/independent-levels/twenty`) whose dictionaries have twenty levels. Each level
has its ID item (`A1` to `A20`) and a record with a text and a number. Logic enters the case `05`, with one node on each
level and two on the levels 2, 10 and 20, and writes each step to `results.txt`.

| Application | Levels that are independent |
|---|---|
| `Deep20Entry_Plain.pen` | none |
| `Deep20Entry_IL.pen` | 3, 6, 11, 16 and 20 |
| `Deep20Entry_AllIL.pen` | all |

The sources are not here, but in that folder of CSPro-DS, where a script (`gen_twenty.py`) writes them.

`expected` has what CSEntry on Windows (8.1.6) wrote and stored. Each line `start: …` stands for a start file with these
settings (`startFileOf` in `test/helpers/recorded-runs.mjs`), which was run with `CSEntry.exe /autorun <start file>` in a
folder with the `.pen` alone, one after the other; `results.txt` was taken away after each of them.

## Keep

A case of two fields: `KEEP_ID`, a number of three digits, and `KEEP_TEXT`, a text. The case is
saved when the text is accepted, and the next case starts. So a test knows which command saves a
case, and sees in the list of cases whether a case was kept.

| What | What it is for |
|---|---|
| The number 999 in `KEEP_ID` | Before the operator sees `KEEP_TEXT`, logic asks a question with `accept` and puts `answer <the number of the answer>` into the field. A test chooses with it when the engine asks the page for something in the middle of a command; with any other number nothing is asked. |
| `KeepSetting(name, value)` | A function of logic: `savesetting`, then what `loadsetting` gives. A page calls it with `CS.Logic.eval`, which runs functions of the application and nothing else. |
| `RunJs(script)` | A function of logic: `JS.eval`, which runs JavaScript in the engine. The tests end the engine's program with it: `std.exit` of that JavaScript is the `exit` of the whole program, and the action that ran it fails with an `ExitStatus`. |

The application does not ask for the operator ID. Its name and the labels of its fields do not speak
of saving or of storage: the tests look for such words in what the page shows when the browser refuses
a save.

## Keys

The operator controls the application. Two functions of its logic see everything that is typed, and do
something else with some of it:

| Key | What `OnKey` does |
|---|---|
| `F8` | Shows a message, and takes the key away |
| `F9` | Makes it `Enter` |
| `F10` | Takes it away |
| `Ctrl+E`, `Ctrl+U` | Goes to the last field, and to the name of the second person |
| `Ctrl+K` | Ends the entry of the case |
| `J`, `K`, `L` | Makes them 1, 2 and 3 in the field `AMOUNT` |

| Character | What `OnChar` does |
|---|---|
| `*` | Takes it away |
| `e` | Makes it `é` |
| `#` | Goes to the first field |

The userbar has a text (the number of the last key, and how many there were), buttons that run a command
of CSEntry or a function of logic, a field, an empty space and colors. **Only once** takes itself away and
changes the others. The command of **Next screen** does not exist in CSEntry Web, so there is no such
button. When `SECOND` is left with the word "hide", "show" or "screen" in it, the bar goes, comes back, or a
message says which number logic got for the missing button.

## Kinds

A form with one field of each kind, all of them empty at the beginning:

| Fields | What they are |
|---|---|
| `D_NUM`, `D_ALPHA`, `D_SHORT`, `D_BLANKS`, `D_MONTH` | Dates: `YYYYMMDD` in a number, `DDMMYYYY` in a text, `DDMMYY`, `DDMMYYYY` in a number without leading zeros, `MMYYYY` |
| `S_AGE`, `S_TEMP` | Sliders: 0 to 120, and -10.0 to 45.5 with one decimal |
| `C_GOODS`, `T_AGREE`, `L_DROP`, `L_COMBO` | Check boxes, a toggle button, a drop down list, a combo box |
| `T_UPPER`, `T_MEMO` | A text in capitals, and one of several lines |
| `WHAT` | The number of what logic shows before the operator sees `RESULT` |
| `RESULT` | What came of it |

| `WHAT` | What logic calls |
|---|---|
| 1 to 5 | `prompt`: a text, a number, in capitals, a password, several lines |
| 6 | `show` of a list of three towns |
| 7, 8 | `accept` and `errmsg … select` with three answers |
| 9, 13 | `syncconnect` with a server that is not there, and with the address in `T_MEMO` |
| 10, 12, 23 | `view` of `page.html`, of the case, and of the file whose name is in `T_MEMO` (a test installs the files with the application) |
| 11, 22 | `execsystem` of a program, and of the address in `T_MEMO` |
| 14, 19 | `selcase` in an external dictionary, of one case and of several |
| 16, 17 | `errmsg` and `warning` with one button |
| 18 | `editnote` |
| 21 | The recording `sound.wav` is played |

## Levels, LevelsOperator and LevelsIndependent

A household with its persons (a roster), and for each of its women a node of a second level with her
children (another roster).

- **Levels** asks before each woman whether there is another one. It has a synchronization of its own, with
  `http://localhost:99999/csweb/api`; a test puts the port of its server in the place of 99999.
- **LevelsOperator** is controlled by the operator, who ends the groups and the levels with the menu.
- **LevelsIndependent**: the second level is independent, so a case can begin there.

## Limits

The number in the first field, `LIMITS_ID`, chooses what logic asks for before the operator sees the
second one, `LIMITS_RESULT`: something that a browser does not have, or has in another way. The second
field gets what the function gave.

| `LIMITS_ID` | What logic calls |
|---|---|
| 1 | `getos`: `<code> <name and version>` |
| 2 | `syncconnect(FTP, …)` with a user name and a password: `ftp <what it gave>` |
| 3 | `syncconnect(FTP, …)` without them, so that CSEntry would ask the operator to sign in: `ftp <what it gave>` |
| 4 | `syncconnect(Dropbox)`: `dropbox <what it gave>` |
| 5 | `CS.MessageBus.wait` on the channel `answers`, for three seconds: the message, or nothing |
| 6 | `CS.Socket.open`: `socket <what it gave>` |

The third field, `LIMITS_COMMENT`, takes any text: a test sees there that the case goes on.

## Lines

The operator controls the application.

| Field | What it is |
|---|---|
| `VISITS` | Protected: how many cases were begun on this device, from an array that CSPro saves (`array … save`) |
| `WIDE` | Protected: `getproperty("MaxDisplayWidth")` |
| `NAME`, `SMALL`, `LARGE` | A text in capitals, and what `tolower` and `toupper` make of it (protected) |
| `P_LINE`, `P_NAME`, `P_AGE` | A roster of up to four persons, whose lines are numbered by the engine. "Skip To" of the age is `<END>`. Logic hides a person with the name GONE (`hideocc`). |
| `GOODS` | How many lines the next roster has ("Occurrence Control Field"). When it is left, logic calls the first line "Bread" and the second one nothing at all (`setocclabel`); when there are four or more, it writes SALT and 12 into the last one. |
| `G_NAME`, `G_PRICE` | A roster of up to five goods |
| `LAST` | A number from 1 to 9. The button **Last** of the userbar goes there (`move to`). |

The title of the window is "Lines of case …" as soon as the number of the case has been entered.

## Lists

| Field | What it is |
|---|---|
| `PLACE` | A number with sixty answers |
| `SURE` | Two answers, after which the Enter key has to be pressed ("Use Enter Key") |
| `LETTERS`, `WORDS` | Texts with answers: the codes of the one have two letters, those of the other up to sixteen |
| `COLOR` | Six answers with pictures. They are not here: `test/browser/keys.mjs` makes them. |

## MainEntry

An application of CSPro-DS (`ds/tests/independent-levels/main/entry`, with `MainEntryStreams.ent.apc` as its logic) that
enters its cases itself: a frame of clusters; the households, an independent level; and their members. The parameter of
the start file chooses what it does; its logic says what there is to choose from. The dictionary is `IndependentLevels_UC2.dcf` of
`cspro/tests/TestData/inputs`.

Its sources are in `sources`, and not beside the `.pen`: the forms of CSPro-DS say nothing about where their fields stand, which
`test/engine-answers.test.mjs` compares for all applications that have their form file beside them.

`expected` is made as that of [Deep20](#deep20).

## Moves

The members of a household in a roster of up to six lines. An empty `P_NAME` says that there is nobody
else, and somebody younger than ten is not asked for `P_JOB` and `P_HOURS`. `P_LAST` has two answers, each
in a color of its own. With the second one logic enters another form file, for another dictionary: the
visitors (`Visitors.fmf`, `Visitors.dcf`), with the same questions.

There are two programs. In **Moves** the application leads, in **MovesFree** the operator.

| Function | What a page gets from it |
|---|---|
| `Person(line)`, `Visitor(line)` | What logic knows of a line: "ANNA 40 COOK 35" |
| `MovePeople(what, line, other)`, `MoveVisitors(what, line, other)` | Logic deletes the line, inserts one before it, sorts all lines by the age, or exchanges two (`what` is "delete", "insert", "sort" or "swap") |

## Numbers

- `HOUSE`, the number of the case, counts by itself ("Auto Increment").
- An answer out of range is accepted after a question in `SEX`, without one in `KIDS`, and never in `STRICT`.
- The lines of the persons are numbered by the engine (sequential and protected); beside the name is its mirror.
- The form of the plots repeats, and its lines are numbered too, but the operator can change them.
- At the end of a case the engine asks whether to accept it. (In the other applications that is turned off.)

## Order

The case is that of Props, but the operator controls the application, that is, goes from field to field in
any order. Each form has one group, as CSPro Designer makes them.

- There are question texts for the level, the two forms, the block `PLOT_SIZE` and three fields; all but
  that of the first form and that of `HOUSE` have a help text too. Each says whose it is.
- The property "Skip To" of `PL_NAME` names the block. The block's logic sets `PL_YEARS` to 7: that shows
  whether it ran.
- A case that is being entered is saved as a partial one every minute.

## Props

A house with its head, its persons (a roster) and its plots (a form that repeats). An empty name ends the
persons, and the plots.

| Field | Its property |
|---|---|
| `PROV` | Persistent: the next case has it already |
| `HEAD`, `HEAD001`, `HEAD002` | Upper case; the other two are its mirrors, on the same form and on the next one |
| `AGE` | "Use Enter Key" |
| `TWICE` | Protected: logic writes twice the age |
| `P_LINE` | Sequential |

The number in `PROV` chooses what logic does:

| `PROV` | What it does |
|---|---|
| 90 | `set attributes(AGE) hidden` |
| 91 | `set attributes(HOUSE) return` and `set attributes(AGE) autoskip`: the other way round than the form has it |
| 92 | `savepartial()` when `AGE` has been entered |

## Rows and Comma

Two rosters: one for nine people that goes across, with labels for its first three occurrences and two fields
in one cell, and one for thirty crops that goes down. Both are larger than what the form shows of them.

**Comma** is the same with a decimal comma, rosters from the right to the left, and fields in an Arabic font.

## Labels

A dictionary in two languages, English and French, with labels for the occurrences of a record (the persons) and
of an item (the scores). There is a roster for each of them, and both show these labels before their lines. After
`NAME` logic gives the second line of both rosters another label (`setocclabel`), and `TONGUE` changes the language:
1 for English, 2 for French. An empty `P_NAME` ends the persons.

## Script

A form that comes again for each of up to five people (`PERSON_FORM`), with a roster of up to three days on it
(`S_HOURS_ROSTER`). In `Script` the application leads: an empty name ends the people, and 99 the days, which stays as the last
of them. In `ScriptFree` the operator leads. Both have the same dictionary and the same logic.

At each of its procedures logic looks into `script.txt`, which a test installs with the application, and does what is written
there. Each line has five columns, filled up with blanks:

| Characters | What |
|---|---|
| 1 to 32 | The procedure, and which time it runs since the application was opened: `S_HOURS postproc 2` |
| 33 to 40 | Whom it moves: `people`, or `days` (those of the person of the case); or `go` |
| 41 to 48 | `delete`, `insert`, `sort` or `swap`; for `go`: `skip`, `advance` or `move`, all of them to a name |
| 49 to 52 | The line |
| 53 to 56 | The other line, for `swap` |

Afterwards it writes into `log.txt` what it knows of the people then: how many there are (`count`), and the hours of each. With
the line `everything` (and `log` in the second column) it does that at every procedure.

CSEntry on Windows opens the application too: the procedures of a session can be compared there.

## Sync

Its logic has three functions that a page runs with `CS.Logic.evalAsync`, so that a test decides when
the application synchronizes and with which server:

| Function | What it does |
|---|---|
| `ConnectTo(url)` | `syncconnect(CSWeb, url, "tester", "secret")`, then `syncdisconnect()`. Gives 1 when the connection was made. |
| `GetVisitsFrom(url)` | Connects, asks the server for the cases of `VISITS_DICT` (`syncdata(GET, VISITS_DICT)`) and disconnects. Gives 1 when all went well. |
| `UpdateFrom(url)` | Connects, asks the server for a newer version of the application (`syncapp()`) and disconnects. Gives 1 when all went well. |

`VISITS_DICT` is an external dictionary (`Visits.dcf`); its data file, `Visits.csdb`, is made by the
engine. The application has one form with two fields that no test fills in.

## Trail

A case of two fields, `TRAIL_ID` and `TRAIL_TEXT`. When the second one is accepted the case is saved,
and logic writes in the ways that the engine keeps in its own memory for a time:

- a line of `trail.txt`, a file that stays open;
- a case of a second data file, `Trail Copy.csdb`, with `writecase(COPY_DICT(noindex))`;
- the persistent variable `trailCases`, how many cases there were. `TrailCaseCount()` gives it to a
  page (`CS.Logic.eval`).

`TrailAsk()` asks a question inside of `savesetting`, and keeps the answer in the persistent variable
`trailAnswer` as well; `TrailLastAnswer()` gives that. `trailAnswer` comes after `trailCases` in the
logic, so the engine reads it after that one when it opens the application.

The `.pff` also names a paradata log, `Trail.cslog`, whose events the engine keeps in the same way.

## Watch

Its second field calls `CS.Geolocation.watchPosition`, which CSPro-DS runs in a thread of its own.
The engine in the browser has one thread, so CSEntry Web refuses the action: logic is told, the
operator sees why, and the case goes on.

`test/browser/smoke.mjs` uses it as an application with a question text and a second field, to see what
the page does when the engine fails. (The watch made it fail once. The engine now has a function that
does so for the tests: `failForTests` in `wasm/src/Bindings.cpp`.)

## Compiling them again

After a change to the sources, make the `.pen` again with CSEntry for Windows. Use a CSEntry of the
same version of CSPro-DS as the engine (8.1.6 when this was written): an engine does not read a
`.pen` that a later version made.

In the folder of the application (PowerShell):

```powershell
& "C:\Program Files\CSPro 8.1.6\CSEntry.exe" "Capture.ent" /pen /binaryName "Capture.pen"
```

and the same with the names of the others, in their folders. When all is well, CSEntry ends by itself
after a few seconds. When something is wrong with the sources it shows a message and waits for it to
be closed.

The format of the source files is CSPro's own: `.ent` (the application) and `.dcf` (the dictionary)
are JSON, `.fmf` (the form) is an INI-like text, `.ent.qsf` (question text) is YAML, `.ent.apc` is
logic. An entry application must have a question text file, even one with a single text.

These files were written by hand, not by CSPro Designer. In a `.fmf` each form has to have exactly one
`[Group]` of its own, in the order of the forms, and the rosters (`[Grid]`) of the form are in that group, as
Designer writes them. The compiler takes other files too, and CSEntry Web runs them, but CSEntry on
Windows and Designer end when they open them.
