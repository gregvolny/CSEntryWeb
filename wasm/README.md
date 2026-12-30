# The engine's build

This folder turns the CSPro data entry engine into the three files that the page loads:
`web/CSPro.js`, `web/CSPro.wasm` and `web/CSPro.data`. They belong together: the last line of `CSPro.js`
(`export const filesOfBuild = …`) names the other two with their checksums. The page compares them while the
engine starts, and the server does not give browsers a version of CSEntry Web in which they come from
different builds ([server/engine-files.js](../server/engine-files.js)). So whoever copies a build copies all
three. Git keeps only `CSPro.js`: after a clone, and after a `git pull` that
brings another `CSPro.js`, the other two have to be built, or copied from where that build was made.

The engine's sources are not here. They are read from a checkout of the
[CSPro-DS fork](https://github.com/gregvolny/CSPro-DS/tree/dev), which the build does not modify.
What is here is the part that the browser needs and the fork does not have: the functions that
JavaScript calls, and the platform layer through which the engine asks the page for a dialog, a GPS
reading or a file.

## Building

```sh
npm run build:wasm                  # or: node wasm/build.mjs
npm run build:wasm -- --clean       # options go after the two dashes
```

| Option | |
|---|---|
| `--debug` | A debug build: large and slow, with assertions. |
| `--clean` | Configure and compile everything again. Needed after a change of Emscripten; the build says so. |
| `--jobs <n>` | How many compilers run at once (default: the number of processors). |
| `--build-dir <dir>` | Where the object files go (default: a folder in the temporary directory; `CSENTRYWEB_BUILD_DIR` names another). |
| `--no-install` | Build without copying the result to `web/`. |

The first build compiles about 800 files and takes a long time. Later builds compile what changed
and link, which takes a few minutes. At its end a build replaces the three files in `web/`, so do not
let it finish while tests run. (With `--no-install` it leaves them alone; the build folder has them, with
the same last line in `CSPro.js`.)

The build folder remembers what it was configured for (`csentryweb-build.json` in it): with another
checkout or other libraries the build configures it anew by itself.

### What it needs

| | Where the build looks | Used here |
|---|---|---|
| Emscripten | The `EMSDK` environment variable: the folder that emsdk was installed in. | 7.0.5 |
| CMake 3.22 or later | The `PATH`. | 4.2.0 |
| Ninja | The `PATH`, or the `NINJA` environment variable (the program itself). | |
| The engine's sources | `../cspro-dev/cspro` next to this repository, or the `CSPRO_DIR` environment variable: the `cspro` folder of a checkout of CSPro-DS, branch `dev`. | CSPro 8.1.6 |
| Third-party libraries for WASM | `third_party/prebuilt/lib/wasm` in that checkout. | |

The third-party libraries are not in the fork's repository. `BUILD.md` in the checkout names the
release of [cspro-libraries-third-party](https://github.com/csprousers/cspro-libraries-third-party/releases)
that goes with the sources; download its archive for WASM and put the `.a` files in
`third_party/prebuilt/lib/wasm`. The checkout's `.gitignore` leaves them out, so the checkout stays
clean.

One of them, yaml-cpp, is compiled here from its sources (`third_party/yaml-cpp`) instead. The engine
reads question texts with it, and the prebuilt library was made with another version of the C++ library
than that of Emscripten 7: every application of CSPro 7.7 ended the engine. The comment in
`CMakeLists.txt` has the details, and says why the other libraries are not concerned. The build stops
when the checkout goes to another version of yaml-cpp.

The object files are not put next to the sources because there are thousands of them, which a
folder that is synchronized (OneDrive, Dropbox) handles badly.

CMake 4.2.0 to 4.2.5 and 4.3.0 to 4.3.2 print a warning about shared libraries when they configure.
The engine has none, and `CMakeLists.txt` takes back the compiler option that those versions add.

After a build, run `npm run test:all`: the tests in Node, then all those in a browser. A server that is
running gives the new engine to the browsers by itself.

## What is in this folder

```
build.mjs                     finds the tools, configures, builds, copies the result to web/
CMakeLists.txt                the engine's libraries (from the checkout) and the module
cmake/StageAssets.cmake       collects what the engine reads from /Assets (CSPro.data)
assets/
    action-invoker-bridge.js  put in front of the engine's action-invoker.js: how a page of the
                              engine, in an iframe, reaches the engine
overlay/                      headers that take the place of headers of the engine (see below)
third_party/yaml-cpp/         the sources of a library that has to be compiled with the engine's compiler
src/
    AddedCases.cpp            cases that are added one after the other, in one session
    Bindings.cpp              the functions that JavaScript calls (the CSProEngine class)
    CSWebAccess.cpp           requests to a CSWeb server that does not take the access token any more
    CommonStoreTables.cpp     the settings of an application: which table is current while the page saves
    CompiledApplications.cpp  which compiled applications the engine runs, also when one updates itself (syncapp)
    DataFileContents.cpp      whether two data files hold the same cases
    EngineJson.cpp            what the engine knows, as JSON: the page, the form, the case tree
    EnteredForms.cpp          the end of a form that logic has entered
    FieldAttributes.cpp       what logic changes of a field (set attributes) reaches the form
    GroupEnds.cpp             how a group, a level and one of their occurrences end when the operator says so
    HostBridge.cpp            how the engine asks the page for something and waits for the answer;
                              everything in the engine that sleeps or polls ends here
    InnerGroups.cpp           a roster on a form that comes again for each person: how many lines it has
    LetterCase.cpp            capital and small letters that the engine would garble
    MovedOccurrences.cpp      what has to go with lines that logic or the operator moves
    NamedOccurrences.cpp      which line logic means when it inserts or deletes one
    OccurrenceChanges.cpp     lines that the operator inserts, deletes or sorts
    OccurrenceLabels.cpp      the labels of lines, after the case in which logic changed them
    OccurrenceValues.cpp      which lines have values (for the three files about lines)
    PartialCases.cpp          cases that are saved before they are complete
    PlaceOfCase.cpp           where the case is after logic has deleted a line, and on the way back
    ProtectedFields.cpp       the way of the operator to and past a protected field that has no value yet
    QuestionTexts.cpp         the texts of the level, the form, the block and the field in one page
    SaveArrays.cpp            the values that save arrays keep from one visit to the next
    UnwrittenData.cpp         puts what the engine holds in memory into its files
    WebApplicationInterface.cpp   what the engine asks of its platform (dialogs, GPS, pictures ...)
    WebActionInvoker.cpp      the Action Invoker for pages, and its platform functions
    WebActionReplacements.cpp the actions that work in another way in a browser, or not at all
    WebHttpConnection.cpp     network requests, with the browser's fetch
    WebLocalFileServer.cpp    the addresses of the engine's pages and their content
    WebUserbar.cpp            the userbar
    WrappedFunctions.h        makes the link fail when an engine function that is replaced has another name now
    pre.js                    JavaScript inside CSPro.js: the order of calls, errors, giving up an
                              engine, network requests
    library.js                functions of Emscripten's JavaScript library that are replaced (fsync)
```

`overlay/` comes first on the include path. Two of its headers replace headers of the engine whose
version for WASM is a placeholder: `WASM/WasmController.h` (the engine's own serves files from a
worker, which needs threads) and `zToolsO/ApplicationInterfaceCreator.h` (the engine's own throws
"WASM_TODO"). When the fork fills those in, they can go. The third, `zHtml/UseHtmlDialogs.h`, adds a
question to the engine's own: whether the page can show HTML dialogs. It cannot at a plain http address,
where a browser has no service worker, and the engine then asks with its plain dialogs. (The page says it
with `configure({ htmlDialogs: false })`.) When a header is added here or taken away, everything is
compiled again.

## How the engine is linked

- **One thread.** The third-party libraries are built without threads, and so is the engine.
- **JavaScript Promise Integration** (`-sJSPI`). This is how C++ code waits for the page (a dialog
  that the operator has to answer, a network request) without freezing it. A browser or a Node
  without JSPI cannot load the engine; `isJspiAvailable` in `web/engine/cspro-engine.js` checks first.
- **WebAssembly exceptions** (`-fwasm-exceptions`, the standardized instructions).
- **An ES module**: `import createCSProModule from './CSPro.js'`.
- **File systems**: memory and Node's (for tests). The page keeps `/CSPro` in the browser's storage
  itself: `web/engine/file-store.js` builds on the file system in memory. File names are matched
  without regard to case, because applications are made on Windows and depend on it.
- `CSPro.data` is the engine's `/Assets` folder: its messages and its HTML pages (dialogs, question
  text, reports).

### What is replaced

The engine's sources are not modified, so what cannot stay as it is in a browser is replaced when the
engine is linked:

- **`fsync`** returns at once (`src/library.js`). Emscripten's own suspends the engine until the
  browser has stored the files, wherever SQLite happens to be, and a call that must answer at once
  cannot be suspended. The page stores the files itself.
- **`emscripten_thread_sleep` and `poll`** (`-Wl,--wrap`) go to `src/HostBridge.cpp`, which lets the
  page run while the engine sleeps.
- **Four actions** (`-Wl,--wrap`, `src/WebActionReplacements.cpp`): `Socket.open` and
  `Geolocation.watchPosition` say that a browser does not have that, `MessageBus.wait` lets the page
  run while it waits, and `Map.prepareGeometry` answers a file that is no GeoJSON with an error instead
  of ending the engine.
- **The logic that a page runs** (`-Wl,--wrap`, `src/WebActionInvoker.cpp`; `LogicInterpreter::EvaluateLogic`
  and `CIntDriver::RunInvoke`): when the page goes away, it goes to its end. The engine's own way is to
  stop it, and that stop stays: with the next movement the case that is open ends without being saved.
- **`set attributes` of logic** (`-Wl,--wrap`, `src/FieldAttributes.cpp`; `CIntDriver::frm_varpause` and
  `frm_varvisible`): what logic sets (`return`, `autoskip`, `hidden`, `visible`) is put into the field of the
  form. The engine leaves that to the window of CSEntry on Windows.
- **The check of a protected field** (`-Wl,--wrap`, `src/ProtectedFields.cpp`; `VARX::InRange`): a field that
  logic computes can still be blank when the operator clicks on it, or leaves out what it is computed from in
  an operator-controlled application. The engine goes past it then. Its own way is to end the program, and
  with it the case that is open. And a line number that counts by itself is also given to a line that is added
  to a stored case.
- **The number of lines of a roster within a form that repeats** (`-Wl,--wrap`, `src/InnerGroups.cpp`;
  `GROUPT::SetCurrentOccurrences`, `CEngineArea::GroupSetCurOccurrence` and `GroupSetCurOccurrenceUsingVar`,
  `CDEGroup::GetItemIndex`): the engine has one set of numbers for a roster and keeps those of the person that the
  operator comes from. Here they are those of the person that the form shows. And the line that the operator is in stays
  the current one when logic deletes lines, or gives values to later ones.
- **The end of a group** (`-Wl,--wrap`, `src/GroupEnds.cpp`; `CFlowCore::GetAtomGroupInfo`): whether the value
  of the field is checked first concerns only the end that the operator asks for. The engine applies the last
  answer also when it ends a group by itself, to a line that does not exist, and then one "Out of range"
  follows the other without an end.
- **Adding one case after the other** (`-Wl,--wrap`, `src/AddedCases.cpp`; `CsDriver::LevelEpilogue` and
  `EngineParadataDriver::LogEngineEvent`): the cases that are added are in one session, as in CSEntry on Windows, so
  the procedures of the application itself run once. The interface for portable platforms adds one case for each
  start. One command goes on for 20 cases at most, because the cases of an application can end by themselves.
- **Cases that are saved before they are complete** (`-Wl,--wrap`, `src/PartialCases.cpp`;
  `CRunAplEntry::ProcessModify`, `InAddMode` and `InModifyMode`): such a case that is begun again at its first field
  is one that is modified, and it can be saved again also where the identification of a lower level is still missing.
  Both are so in CSEntry on Windows.
- **The end of a form that logic has entered** (`-Wl,--wrap`, `src/EnteredForms.cpp`; `CFlAdmin::DisableFlow`):
  "Advance to End" in such a form comes back when all of its fields are filled. The engine goes on for ever then,
  also in CSEntry on Windows.
- **The line that logic inserts or deletes** (`-Wl,--wrap`, `src/NamedOccurrences.cpp`;
  `CIntDriver::exinsert_delete`): in a form that comes again for each person, `delete(HOURS_ROSTER(3))` deletes the
  third line. The engine takes the number of the person for that of the line.
- **The place of the case after logic has deleted a line** (`src/PlaceOfCase.cpp`; `CsDriver::RunEventProcs` in
  `src/InnerGroups.cpp`): the case stays at the number of its line, and goes one line up with its person when nobody is
  there any more. The engine shows the right line but goes on from the wrong one. The same file lets a click and
  "Previous Field" reach the first line of a roster that was left empty.
- **Capital and small letters** (`-Wl,--wrap`, `src/LetterCase.cpp`; `towupper_l` and `towlower_l` of the C
  library): a letter whose capital has another number of bytes stays as it is where the engine would garble the
  text, ß for example.
- **Lines that the operator inserts, deletes or sorts** (`-Wl,--wrap`, `src/OccurrenceChanges.cpp`;
  `CsDriver::Set3DTarget`, `GROUPT::InsertOcc`, `DeleteOcc` and `SortOcc`): the engine stays at the first line when
  that is where it has to go, and lines in which nothing was entered keep their places. Otherwise it comes by an empty
  line first, and in an application whose logic ends the roster at an empty name all the lines behind it are removed
  from the case. On a form that comes again for each person, what is inserted or deleted is the line that the operator is
  in, and not always the first one.
- **What goes with lines that are moved** (`-Wl,--wrap`, `src/MovedOccurrences.cpp`; `GROUPT::DoMoveOcc` and
  `SortOcc`): the engine moves the values but not the marks by which it knows what was entered. Where the application
  leads the operator, answers that came to a line in which the question had been skipped were lost, whenever logic
  inserted, deleted, sorted or exchanged lines.
- **The labels of lines** (`-Wl,--wrap`, `src/OccurrenceLabels.cpp`; `GROUPT::SaveOccLabel` and
  `ResetOccLabels`): after a case in which logic changed them (`setocclabel`), the lines of a roster get back what
  stood before them, in the language of now. The engine only remembers what the dictionary has, with the language
  of then, and gives the labels of an item to its record.
- **An application that updates itself with `syncapp`** (`-Wl,--wrap`, `src/CompiledApplications.cpp`;
  `ApplicationPackageManager::InstallApplication`): a program that this engine does not run, because a newer CSPro
  has compiled it, does not replace the one that the operator works with; logic is told that the update failed, and
  the operator why. And a program that was replaced always counts as newer, so the application starts again with it.
- **A program that is damaged behind its logic** (`-Wl,--wrap`, `src/CompiledApplications.cpp`;
  `CRunAplEntry::LoadCompile`): the operator is told why it does not open. The engine says it only for the
  dictionaries, the forms and the logic, and ends without a word for the question texts.
- **The button that has the keyboard in a message** (`-Wl,--wrap`, `src/WebApplicationInterface.cpp`;
  `CEntryDriver::HandleErrorMessage`): the page gets its number with a message that is shown without HTML dialogs. The
  engine leaves it out there, and the `Enter` key then accepted a value that is out of range.
- **The size of the screen** (`-Wl,--wrap`, `src/WebApplicationInterface.cpp`; `Screen::Instance`): it is asked
  for every time, because the window of a browser can get another size. The engine asks once.
- **The start of an application** (`-Wl,--wrap`, `src/SaveArrays.cpp`; `CIntDriver::StartApplication`): the
  values of save arrays are read. A `.pen` does not say that an application has them, and the engine
  believes it.
- **The pages that the engine writes itself**, question texts for example (`-Wl,--wrap`,
  `src/WebLocalFileServer.cpp`; `PortableLocalFileServer::CreateVirtualHtmlFile`): a page is let go of when
  it is no longer shown. Otherwise everything that was ever shown would stay in memory.

When CSPro-DS renames one of the functions, or an option is missing, the link fails with "undefined symbol:
__real_…" (`src/WrappedFunctions.h` sees to that; the linker itself says nothing): `CMakeLists.txt` and the file
with the replacement have to get the new name. `WebActionReplacements.cpp`
says how the linker does it, and which functions cannot be replaced in this way.

## Calls into the engine

`src/Bindings.cpp` exports one class, `CSProEngine`. `configure(options)` comes first; the comment at the function
has the options (the address of the page, the operator, the device, the browser and its screen, the language, whether
the page can show HTML dialogs). The other functions are of two kinds:

- **Commands** do what the operator does (start a case, go to the next field, stop) and can wait for
  the page. They return a promise. The engine carries out one at a time, and refuses a command
  while another is waiting ("The engine is busy. Wait until what it is doing has finished.").
- **Queries** read (the current page, the cases, the case tree) and answer at once, also while a
  command is waiting.

While a command waits, a page of the engine can call the engine again: the dialog that the command
is waiting for runs an action, for example. All those calls share one C stack, so the call that
started last has to finish first. `pre.js` keeps that order (it calls the calls in progress
"activations"). The engine is only suspended in `src/HostBridge.cpp`, where a call waits for its turn
before it goes on. Code that is added here must not suspend it anywhere else.

A function that returns no promise cannot be suspended, so nothing that it calls can wait for the page:
`Host::CanWait` says so, and the engine then does what it does without an answer.

### Errors

No C++ exception leaves the engine through JavaScript. A function that fails returns an error
object and a wrapper in `pre.js` throws it: a `CSProEngineError`.

- Most are the engine saying no ("No case is open."). The engine is as it was.
- An error whose `unexpected` is `true` comes from an exception that the engine did not raise itself
  and did not catch. It cut off whatever the engine was doing, and nobody knows in what state it
  left the engine: the session must be given up. `Run` in `Bindings.cpp` tells the two apart; the
  page is also told through `Module.csproOnUnexpectedError`. An exception that comes out of a movement
  (a case that starts, the next field) is always one of these, also when the engine raised it: the
  engine does not move any more afterwards. (`Move` in `Bindings.cpp`.)
- Logic that cannot go on makes the engine end its program (`exit`), which arrives in JavaScript as
  an `ExitStatus`. A fault in the engine's code arrives as a `WebAssembly.RuntimeError`.

After an unexpected error, an `ExitStatus` or a `RuntimeError`, that engine cannot be used any more.
The page gives it up with `Module.csproAbandon()`: nothing that is suspended goes on after that, and
network requests are ended. Then it starts a new engine with the files of the old one; the comment at
the top of `web/engine/cspro-engine.js` says how.

`failForTests(kind)` makes the engine fail in one of these ways (`exception`, `abort` or `trap`). It is
there for the tests, which could not do it otherwise once the known causes were gone.

### What the engine holds in memory

Some of what the engine has been told to store reaches its files only when the application is closed:
events of the paradata log, text that logic writes to a file, cases that logic adds to a data file
without an index, persistent variables. A page can go away at any time, so the page calls
`writeUnwrittenData()` at the moments after which it can. The function can be called while a command
waits, and changes nothing for the engine. `src/UnwrittenData.h` says more.

### Network requests

The engine makes its requests (synchronization, `CS.Network`) with `Module.csproHost.fetch(url, init)`
when the host has that function, and with the global `fetch` otherwise. `init.signal` is aborted when a
request is ended; a function of the host should pass it on.

A request ends with an error when the status and the headers have not arrived within 180 seconds (more
for a request that carries data), or when no piece of the body has arrived for 180 seconds. The page
changes the limits with `Module.csproNetworkLimits({ response, stall, uploadSpeed })`, in milliseconds
and bytes per second; 0 turns a limit off. `Module.csproCancelRequests(webViewId)` ends the requests
that are in progress, all of them or those of one web view, and returns how many; the engine takes
them as cancelled. `web/engine/cspro-engine.js` has both as `networkLimits` and `cancelRequests`.

A synchronization shows its progress with the `progress` notification. Its Cancel button calls
`cancelProgress()`; while a request waits, the engine looks every 200 milliseconds whether that
happened.

Requests to a CSWeb server go through `src/CSWebAccess.cpp`, which corrects what the engine does when the
server refuses its access token: the request that is made again gets the new token, a refresh token that
the server refuses leads to signing in and not to the same request without an end, and without a network,
or with a server that is out of order, the operator is told so and does not have to sign in first.

## What the engine asks of the page

The engine reaches the page through `Module.csproHost`, an object with these functions:

- `request(type, payload)` may return a promise; the engine waits for the answer.
- `notify(type, payload)` must answer at once.
- `fetch(url, init)`, optional: see "Network requests" above.

An answer of `undefined` means "not handled", and the engine does what it does without a user
interface. `src/WebApplicationInterface.cpp` has the types and their payloads. A few answers have
rules that are easy to get wrong:

| Request | Rule |
|---|---|
| `gpsRead` | `waitTime` is in **milliseconds** and `accuracy` in meters. The answer is the text `latitude;longitude;altitude;satellites;accuracy;readtime`, with nine decimals, the time as `HHmmss` in local time, and `-1` for what is not known. The text `cancel` means that the operator gave up (logic gets -1); an empty text means no position (logic gets 0). |
| `captureImage` | The page writes the picture to `outputPath`, in the engine's file system, and answers `true`. The engine reads the file and deletes it. |
| `selectDocument` | The page copies the chosen files into the engine's file system and answers `[{ path, name }]`. |
| `htmlDialog` for `errmsg` | The engine shows the dialog again until the answer has the index of one of its buttons. |
| `messageDialog` | `defaultButton` is the button, counted from 0, that the `Enter` key has to press: "No" in the question whether a value that is out of range is accepted. It is missing when logic names none, and then the `Enter` key must not press one of several buttons. |

A notification that is easy to miss: `partialSave` comes when logic has saved the open case partially
(`savepartial`). The list of the cases has to be read again then.

## Things to know about the engine in this build

The bindings work around these, so the page does not have to:

- The interface for portable platforms turns the PFF's `AutoAdd` off when it loads an application. The
  bindings turn it on again (`src/AddedCases.cpp`). `getCurrentPage().caseNumber` counts the cases that have
  begun, and the page sees from it that another one has followed.
- When a case ends by itself and no other follows, the engine stays started with no current page; the page
  then stops it.
- An `OnStop` function of logic decides what happens when the operator stops, by its value as in CSEntry on
  Windows: with 0 the case stays open, and a movement that logic has asked for is made.
- Sorting occurrences, ending an occurrence, moving to a field with a click and skipping to a block are
  not part of the engine's interface for portable platforms (`CoreEntryEngineInterface`). The bindings
  call the functions of `CRunAplEntry` that CSEntry for Windows calls, and then tell the interface where
  the case is.
- The interface's `EndGroup` removes an empty occurrence even where CSEntry does not offer the command,
  and takes a block for a field when it looks whether the occurrence is empty. The bindings end a group
  themselves, by the rule of CSEntry for Windows.
- Some of what CSEntry does with a field is done by its window on Windows, and the portable code only has
  what is needed for it. The page is told in `getCurrentPage()`: the number of a field that counts by
  itself (`sequence`), where the plus key goes (`plusKey`), and the question and help texts that belong
  together (`questionTextUrl`, `helpTextUrl`). A value that logic hides is marked in `getFieldValues()`,
  and is not in `getCaseTree()`.
- A form file that comes from a `.pen` can have no dictionary name; the bindings take the name from
  the dictionary itself.
- `getos()` answers 20, as on Android: the engine says 10 only on Windows.
- FTP, and services that need the operator to sign in with OAuth (Dropbox, Google), are refused where
  the engine expects a connection to fail: the operator is told why, and `syncconnect` gives 0. An
  error at an earlier place would cut off the logic that called it.

Which applications run is decided by the engine's own code (`Application::serialize` and
`Serializer::OpenInputArchive`), not here: those of CSPro 7.7 up to the engine's own version.
`checkCompiledApplication` in `src/Bindings.cpp` applies the same rule to the numbers at the start of a
`.pen`, for the installer, which asks before it writes one. `test/pen-versions.test.mjs` checks the
rule, and that both say the same. It also fails when CSPro-DS changes one of the texts by which
`web/components/csentry-mfc-view/app/load-problems.js` knows what the engine says.
