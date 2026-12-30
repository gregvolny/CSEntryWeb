# CSEntry Web beside CSEntry on Windows

CSEntry Web runs the same engine as CSEntry on Windows, and its window is made after that of CSEntry on
Windows. Whoever knows the one can use the other. This document says where they differ: in the
[keys](#keys), in the [commands](#commands), [on the form](#on-the-form), in the
[life of a case](#the-life-of-a-case), in [what logic can do](#logic) and in [what the device
gives](#the-device).

Where it says "on Windows", CSEntry 8.1.6 is meant. Most of it was seen by giving both programs the same
keys and comparing the fields, the messages and the stored cases.

## Keys

On the form:

| Key | What it does |
|---|---|
| `Enter`, `Tab`, `↓` | The value is accepted, and the case goes on. |
| `Shift+Tab`, `↑` | Back to the field before. |
| `←`, `→` | Move in a text. In a number they go to the field before and to the next one, until something is typed. |
| `Ctrl+Enter` | A new line, in a text of several lines. There `↑` and `↓` leave the field only from its first and last line. |
| `+` on the number pad | What the field's "Skip To" says, in an application that the operator leads. |
| `/` on the number pad | End of the group occurrence. |
| `Space` | Empties a number. |

The commands, as in the menus: `Esc` or `Ctrl+S` stop, `F2` help for the field and back to the question,
`F3` insert a group occurrence and `Ctrl+F3` after the present one, `F4` delete it, `F5` sort, `F6` go to,
`F7` previous persistent value, `F10` advance to end, `F12` end level occurrence and `Ctrl+F12` end level,
`Ctrl+/` end group, `Ctrl+F` find an answer or a case, `Ctrl+J` full screen, `Ctrl+K` show responses,
`Ctrl+L` change language, `Ctrl+M` modify case, `Ctrl+N` field note, `Ctrl+O` open an application, `Ctrl+R`
save partial case, `Ctrl+T` names in the case tree, `Ctrl+Shift+S` synchronize. In the list of the cases also
`Ins` insert, `Del` delete, `Ctrl+A` add, and `Ctrl+Home`, `Ctrl+PgUp`, `Ctrl+PgDn` and `Ctrl+End` for the
first, previous, next and last case. `Alt` and a letter opens a menu.

- **A browser keeps four keys for itself in a window with tabs**: `Ctrl+N`, `Ctrl+T`, `Ctrl+PgUp` and
  `Ctrl+PgDn`. They work when CSEntry Web is [installed](../README.md#installing) and has a window of its
  own. The menus work everywhere. Edge also keeps `Ctrl+Shift+S`, for its pictures of a page: synchronize from
  the menu there.
- `Ctrl+A`, `Ctrl+C`, `Ctrl+V`, `Ctrl+X`, `Ctrl+Y` and `Ctrl+Z` do in a field what they do in every text of a
  browser. (On Windows `Ctrl+C` shows the responses of one field.)
- **What is typed while the engine is busy** is kept and applied in order, up to 100 keys. It is dropped when a
  window opens meanwhile, so that nobody answers a question that was not read.

Typing works as in other texts of a browser. The small differences from Windows:

| | CSEntry Web | On Windows |
|---|---|---|
| Typing inside a text | Put in at the caret. | Takes the place of the letter behind the caret (not in Unicode boxes). |
| `←`, `→` at the ends of a text | Stay in the text. | Leave the field. |
| `→` in a text just reached | To the end of the text. | Behind its first letter. |
| `Home`, `End` | To the ends of a text. | Nothing, in a box of one line. |
| `Backspace` in a field just reached | Takes the last character away. | Nothing in a text. |
| `Delete` in a field just reached | Empties a text. | Takes its first letter away. |
| `Delete` inside a number | Takes the next digit away; behind the last digit it empties the number. | Empties the number. |
| A click in a text | Puts the caret there. | The next key replaces the text. |
| A letter in a number | Refused, the number stays. | Empties a number that was just reached. |
| A comma, where the application has a decimal point | Taken as the decimal mark. | Dropped: `1,5` becomes 15. |
| After `Esc` and *Cancel* | What is typed takes the place of the old value. | Digits are added to the old number. |

## Commands

These are not here: Insert, Add and Delete Level Occurrence; Previous and Next Screen (`PgUp` and `PgDn` in a
case); Open Data File; Interactive Edit; Verify; Pause; Operator Statistics; the views of partial, duplicate and
deleted cases; the order of the cases; Show Case Labels; Recent Files; Manage Credentials; Help Topics (`F1`);
the menu of the right button on a case; the *Clear* button of a note; the window with a number pad.

These are here and not on Windows:

- **Find an answer** (`Ctrl+F` in a case) looks for a text in a long list of answers.
- **Insert Group Occurrence** asks before it when the roster is full: the last line would be lost with what was
  entered in it.

These are different:

- **Find Case** also takes a part of the identification or of the label, and chooses the case in the list. The
  whole identification opens the case, as on Windows.
- **First, Previous, Next** and **Last Case** move in the list of the cases; on Windows they move from one open
  case to another.
- **End Level Occurrence** and **End Level**, where the application leads: they go to the end, as CSPro's help
  says. Windows refuses them there (message 91601).
- **Insert Case** takes the level of the case that is chosen in the list; Windows asks for the level.
- **The nodes of a case** with several levels are not in the list of the cases. Open the case, and go from node
  to node with `F12`.
- **View Case** shows the first node of each lower level, on Windows too.

## On the form

| | |
|---|---|
| List of answers | It stands beside its field, as on Windows, but cannot be moved. A text field without a list of its own has one too, when it has a value set. Codes with more than 10 characters are left out. A day chosen in the calendar waits for *OK* or `Enter`. |
| Rosters with free movement | They work as rosters without it. |
| "Skip To" | The plus key goes to a block too. CSEntry on Windows does not find the block in a compiled application, and goes to the next field. |
| Messages | A message is a window that is closed with one of its buttons, `Enter` or the space bar. `Esc` closes it only in an application without HTML dialogs; otherwise it comes again, as on Windows. When logic names no default button, none of several is chosen: `Tab` or the arrow keys choose one. On Windows the messages of an application that the operator leads stand in the form and are closed with `F8`. |
| Colors, fonts | The application's. The language of the page's own menus is English. |

### Rosters, and forms that repeat

A form that repeats has a roster of its own for each person, say. There CSEntry Web keeps the lines of the
persons apart, where CSEntry on Windows mixes them up in some cases:

- Inserting, deleting, sorting and **End Group** work on the lines of the person who is shown. (On Windows **End
  Group** and **Delete** at the empty line behind the others delete that person's first line.)
- When logic inserts, deletes, sorts or exchanges lines or persons, all their answers go with them, those that
  were entered stay entered, and logic sees the lines of everybody afterwards.
- After an insertion the case goes straight to the new line, and after **Sort** it stays at its field. On Windows,
  where the operator leads, it goes through all lines from the first one and stops at the first blank number.
- "Occurrence 1 of 4" counts the lines of the person who is shown; on Windows those of the person before.

When logic deletes a line, the case stays at the number of its line. When nobody is in a line with that number any
more, it goes one line up together with its person, to the same field. When its own line was the one deleted and
nobody comes into it, it is at the first field of the empty line. (Windows shows the line before and goes on from
the wrong one.)

Line numbers that count by themselves stay as they are behind a line that is inserted or deleted, on Windows too.

## The life of a case

- **Stopping** asks what CSPro asks on a phone or a tablet: *Partial Save*, *Advance to End* (where the application
  leads) or *Save Changes* (where the operator leads), *Discard Changes*, *Cancel*. The second one is offered only
  for a stored case. None is chosen at first; on Windows *Partial Save* is.
- **Partial Save** says nothing when it has saved.
- **Adding** goes on with the next case in the same session, as on Windows: the procedures of the application itself
  run once, not with every case. A form that logic opens with `enter` still has the last case's values then, on
  Windows too: logic clears them with `clear`.
- **Nodes** of a lower level that have the same number under one parent are merged when the case is stored, on
  Windows too.

### Start files (`.pff`)

`StartMode`, `StartLevel`, `Key`, `AutoAdd`, `Lock` and `OnExit` work as on Windows. The differences:

- `StartMode=Verify` shows the list of the cases.
- `FullScreen` and `NoMenus` do not hide the list of the cases.
- `Lock=Modify`: `Enter` on a case shows it in the questionnaire viewer.
- `OperatorID` is used without asking the operator again.

## Logic

| | |
|---|---|
| `OnKey`, `OnChar` | They get the keys as on Windows, but not `Shift`, `Ctrl` and `Alt` alone, nor `Ctrl` with A, C, V, X, Y or Z, `Ins` with `Ctrl` or `Shift`, a text that is pasted, or what is typed in an open menu. Characters that `OnKey` makes from another key with `Shift` are those of an American keyboard. |
| Userbar | Complete, except the commands `InsertLevelOcc`, `AddLevelOcc`, `DeleteLevelOcc`, `PreviousScreen` and `NextScreen`. `ToggleResponses` shows or hides the responses of all fields, like `ToggleAllResponses`. |
| `set errmsg(operator)` | No effect. |
| `changekeyboard`, `setfont`, `setcapturepos`, `trace` to a window | No effect, as on a phone. |
| `getos()` | 20, as on Android. The name that it can give besides is `WASM`, and the version is the name of the browser. |
| `getorientation`, `setorientation` | They do nothing on a computer. |
| `execsystem` | Opens web addresses (`browse:` and `html:` with `http` or `https`). It cannot run programs, and gives 0. A browser opens a window only shortly after a key or a click; when it does not, logic gets 0. |
| `view` | Shows pages, texts, pictures and PDF files. A file that a browser cannot show (a document of Word or Excel, for example) is offered for downloading. |
| Background page | The page `form-qsf.html` of an application runs while the application is open, at an address where pages can be shown. A browser slows down the clocks of a page that nobody looks at. |
| "Allow Access?" | An application without an access token is asked for once for each of its pages, the background page included. |
| Passwords and tokens that logic stores | Kept until the page is closed, not between visits. |
| Paradata | The log is written. It has no counts of the keys that were pressed. The `.log` file with the statistics of the operators is not written. |
| `CS.MessageBus.wait` (CSPro-DS) | Waits as on other devices when logic or `CS.MessageBus.waitAsync` calls it, and the page goes on meanwhile. A page that calls it without `Async` gets a message that is there already; when none is there, the call fails and says how to wait. |
| Not available | Bluetooth, FTP, signing in to Dropbox or Google (OAuth), programs of the device; of the actions of CSPro-DS, serial ports, Wi-Fi Direct, sockets, `CS.Wasm`, the secure store, R and database servers. Logic that uses one of them gets what the function or the action gives when it fails, and goes on. |

## The device

| | |
|---|---|
| Position (`gps`) | The browser's position; the browser asks the operator for permission. `gps(open)` fails when positions are blocked for the site. A reading that has to wait for a position that is accurate enough shows a window with the time that is left and the accuracy so far; its **Cancel** button ends the reading, and logic gets -1, as when a reading is cancelled on Android. The number of satellites is not known. `gps(readInteractive)` and `gps(select)` take an ordinary reading: there is no map. |
| `CS.Geolocation` (CSPro-DS) | `getCurrentPosition` takes a reading as above. `watchPosition` is refused: a watch needs a second thread, and the engine in the browser has one. |
| Photos | A picture from the camera or from a file. |
| Signatures | Drawn with the mouse, a finger or a pen. |
| Barcodes | Typed in. |
| Recordings | `Audio.play` shows a window with the recording, which the operator can stop and close. Nothing can be recorded. |
| Documents (`CS.System.selectDocument`) | Files of the device, chosen by the operator. They are copied to the files of the engine, and logic gets the copy. |
| Not available | Maps, tracing polygons, readings in the background for the paradata log. |
