# CSPro CAWI: CSEntry Windows Web

In the forum of the CSPro users: <https://csprousers.org/forum/viewtopic.php?p=19429#p19429>

**CSEntry Web** is CSEntry, the data entry program of
[CSPro](https://www.census.gov/data/software/cspro.html), in a web browser, with the look and the keys of
CSEntry on Windows: a menu and a toolbar, the cases or the case tree on the left, the form with its tick
marks on the right.

The CSPro engine is the same C++ code that runs CSEntry on Windows and Android, taken from the
[CSPro-DS fork](https://github.com/gregvolny/CSPro-DS/tree/dev) (CSPro 8.1.6) and compiled to
WebAssembly. It runs **in the browser**. The server only hands out files: the web application and the
CSPro applications that it offers. The applications that an operator installs and the data that they
collect are kept in the browser, on the operator's device. CSEntry Web itself is kept there too, so it
starts without a network, and it can be installed like a program of the device.

- [Requirements](#requirements) and [Start](#start)
- [Applications](#applications): installing and updating them, which ones run, where the data is
- [Installing it and working without a network](#installing-it-and-working-without-a-network), with
  [updates](#updates) of CSEntry Web itself
- [What works](#what-works), [Synchronization](#synchronization-and-other-network-requests) and
  [Limits](#limits); [docs/differences.md](docs/differences.md) compares it with CSEntry on Windows,
  key by key and command by command
- For whoever changes it: [Tests](#tests), [Building the engine](#building-the-engine),
  [How it is put together](#how-it-is-put-together)

## Requirements

| | |
|---|---|
| Browser | One with WebAssembly JavaScript Promise Integration (JSPI): Chrome and Edge have it since version 137, Firefox since 153, Safari since 27 (on an iPhone or iPad that means iOS or iPadOS 27, whatever the browser). The start page says so when a browser lacks it. Tested with Chrome 159 and Edge 159 on Windows. Firefox, Safari and phones were not tried. |
| Address | `https://…`, or `http://localhost` on the computer that runs the server. Only at such an address do browsers let CSEntry Web show the pages of an application (question text, reports, its own dialogs, *View Case*), start without a network, be installed, and read the position of the device. At another address applications still run: what logic asks is shown in plain windows, and the start page says what is left out. |
| Node.js | For the server and the tests. The tests run the engine inside Node, which needs JSPI there too: Node 25 or later. Developed and tested with Node 26.13. |

## Start

```sh
npm install
npm start
```

Then open <http://localhost:3003/>. The start page lists the applications on this device and the ones
that the server offers. **Install** one, then **Open** it.

After a clone, `web/CSPro.wasm` and `web/CSPro.data` are missing: git does not keep them, because they
are large and made. See [Building the engine](#building-the-engine).

| Environment variable | Meaning | Default |
|---|---|---|
| `PORT` | The port of the server. | `3003` |
| `HOST` | The network interface. `127.0.0.1` accepts only this computer. | `0.0.0.0` (the whole network) |
| `CSENTRY_APPLICATIONS` | The folder with the applications that the server offers. | `storage/applications` |
| `UPDATE_DELAY` | How many seconds nothing may have changed in the `web` folder before browsers are offered it as a new version of CSEntry Web (see [Updates](#updates)). | `60` |

Other computers need an `https` address. Put the server behind a reverse proxy that has a certificate.
CSEntry Web has to be at the root of its address: `https://survey.example.org/`, not
`https://example.org/csentry/`.

## Applications

An application is a folder as CSPro's *Deploy Application* tool makes it: the `.pen` files, the `.pff`
files that start them, and whatever else the application reads. Three ways lead to the device:

- **From the server.** Each folder of `storage/applications` that contains a `.pff` file of a data
  entry application is offered. The programs that can be started are the PFF files whose
  `ShowInApplicationListing` is not `Hidden` or `Never` (when all of them are, those are offered).
  The folder can be a link to a folder elsewhere; links inside an application are left out. An
  application that the server cannot read completely is not offered, and the server's window says why.
- **From a folder of the computer**, chosen on the start page.
- **From a `.zip` file** of such a folder.

When the files on the server change, the start page offers an **Update**. (It goes by what is in the
files, so another copy of the same files is no update.) The programs and the PFF files are then those of
the new version. Any other file can hold what was collected on the device, whatever its type: the cases,
but also a photo or a text that logic wrote. So an update replaces such a file only when nothing has
changed it since it was installed. When it has changed and the new version has another one, the device
keeps its own, and the start page names it. A file that the application's deployment specification marks
"only on first install" is not replaced either.

An installation or an update is all or nothing. Every file is loaded before the first one is written,
so when the download breaks off or is canceled nothing is installed, and an application that was there
stays as it was. The engine is asked about the compiled programs too before anything is written: an
update with a program that this CSEntry Web does not run (see below) is not made, and the version on
the device goes on running.

Everything in an application's folder on the server is sent to whoever can reach the server. Do not
keep collected data there.

### Which applications run

Compiled ones (`.pen`), made by CSPro 7.7 or a later version up to that of the engine, CSPro 8.1. The
engine in the browser cannot compile an application from its sources.

A `.pen` that was made by an older or a newer CSPro is refused, when it is installed, when it is opened
and when an application updates itself (`syncapp`), and nothing on the device changes. CSEntry Web then
says that the application is too old or too new, and what to do. For a newer one the start page also
offers **Check for an update**, which asks the server at once whether it has a newer CSEntry Web. A
`.pen` has a number for its format besides the version of CSPro, so a development version of CSPro with
a newer format is refused too, even when it calls itself 8.1. (`syncapp` refuses an update only for a
program that a `.pff` starts or that replaces one that runs: the others in the package can be for other
devices.)

The tests check that rule with programs in every format from that of 7.7 to that of the engine. They were
compiled by 8.1 and then rewritten in the older formats: a program that CSPro 7.7 itself compiled was not
at hand. Try yours before you rely on it.

The start page explains three other cases in the same way: the `.pen` is missing (only the sources
were installed), it is damaged, or it keeps its JavaScript as bytecode only
(`bytecodeSerialization: bytecodeOnly`), which a browser cannot run.

### Applications are trusted

The pages of an application (its question text, dialogs and reports) are part of the page of CSEntry
Web. A script in them can do what CSEntry Web can do: read and change the data of every application on
the device, and use whatever else is at the same address in the name of the person who is signed in
there. Applications run with such rights in CSEntry on other devices too. Offer and install only
applications of people whom you trust.

### Where the data is

In the browser's storage for the site (IndexedDB), separately for each browser profile and each
address. It stays there until the application is removed on the start page or the browser's data for
the site is cleared. The server never receives it.

- **Data…** on an application's card downloads its data files.
- **Remove** deletes the application together with its data, after a warning. Data that another
  application works with too stays.
- An application that synchronizes (`syncdata` and the other sync functions) sends its data where its
  logic says, as on any device.
- A private window forgets everything when it is closed.

What the engine has written (a case, a partial save, a setting) is in the browser's storage before
CSEntry Web goes on with the next field or the next case. The browser stores all the files that
changed in one step, or none of them, so a data file is never stored half written. In the tests Chrome
is ended by force 0 to 400 milliseconds after a case was saved, and has the case when it starts again.
A device that loses its power is another matter, and was not tried.

When something is wrong with the browser's storage, CSEntry Web says so and goes on:

- **The browser refuses the files** (its storage is full, for example) **or does not answer.** A red
  line at the bottom of the window says why what is entered is not being saved, and stays until it is.
  Until then the data is only in the memory of the page, so the page has to stay open; the browser asks
  before it is closed. CSEntry Web tries again after every step of the operator and every 15 seconds,
  and when the operator chooses **Try again**. **Data…** on the start page works meanwhile, and
  removing an application there makes room.
- **Somebody clears the browser's data** while CSEntry Web is open: everything is stored again from
  memory.
- **The browser is set to let sites store nothing**: CSEntry Web does not start, because nothing could be
  kept, and says what to allow.
- **A stored file cannot be read** (a damaged disk): the start page names it and leaves it as it is.
  CSEntry Web asks before it opens the application of that file, because a new and empty data file
  could take its place.

### One tab at a time

CSEntry Web works in one tab or window at a time. Each would have its own copy of the files, and the
one that saved last would undo the work of the other. A second tab says that CSEntry Web is already
open, and starts by itself when the first one is closed or goes to another address. (That can take
some seconds.)

## Installing it and working without a network

A browser that has opened CSEntry Web once keeps it: the page, the engine and the icons, 36 files of
19 MB together (the server sends them compressed, about 6 MB). From then on CSEntry Web starts
without a network on that device. The applications that were installed and the data were in the
browser's storage already, so an operator who is out of reach of the server opens an application,
takes cases and saves them as before.

The start page says how things stand, under the line with the engine's version:

- *CSEntry Web starts without a network on this device.*
- *Getting ready to start without a network: CSEntry Web is being downloaded…* The first visit shows
  the start page at once and downloads the rest behind it. Keep the page open until the line changes.
- *CSEntry Web needs its server to start: …*, with the reason: the download did not finish (it is
  tried again by itself), the browser did not store the files, or the server gave no list of the
  files to keep (see [A plain web server](#a-plain-web-server)).

*Help › About CSEntry Web* shows the version that is kept and how much the browser stores.

### Installing

Installing is not needed for working without a network. It gives CSEntry Web an icon among the
programs of the device and a window of its own, without the browser's address bar. In that window it
also has the four keys that a browser keeps for itself in a window with tabs
([docs/differences.md](docs/differences.md#keys)).

| Browser | What the operator does |
|---|---|
| Chrome and Edge, on a computer or on Android | **Install CSEntry Web** on the start page, or *Help › Install CSEntry Web…*. The browser then asks whether to install. Both are shown only when the browser offers the installation to the page; the browser's own menu and the symbol at the end of the address bar do the same. |
| Safari on an iPhone or iPad | The Share button, then *Add to Home Screen*. The icon opens CSEntry Web with a storage of its own, apart from Safari's: do this first, and install the applications there. |
| Safari on a Mac | *File › Add to Dock…* |
| Firefox | On Android, the menu has an entry that installs the page or adds it to the home screen. On a computer Firefox does not install web applications: CSEntry Web is used in a tab there, and starts without a network in the same way. |

The names of the browsers' menu entries change between versions. CSEntry Web shows no button of its
own in Safari and Firefox, because those browsers do not let a page offer the installation.

What was tried, in headless Chrome and Edge: the browser finds nothing that keeps CSEntry Web from being
installed and offers the installation to the page, and the page passes the operator's click on to it.
The browser's own window that asks, the window of an installed CSEntry Web, Safari, Firefox and
a phone were not seen. What the table says about them comes from their makers' documentation.

### What needs the network

- The part **On the server** of the start page: the list of the server's applications, and
  installing or updating one of them. Without the server the start page says "The server's
  applications cannot be listed: …"; the applications **on this device** are not affected. **Ask
  again** asks once more, and so does the page itself when the browser says that the network is back.
- Synchronization, and anything else that an application itself asks of the network.
- The first visit of a browser, and getting a new version of CSEntry Web.

### Updates

Every time CSEntry Web is opened and the server can be reached, the browser asks the server whether
its files have changed. When they have, the browser downloads the new version completely while the
operator goes on working with the one that is running. A page that is in use is never changed under
the operator. When the download is complete, the start page says **A new version of CSEntry Web is
ready** with the button **Restart to update**, which saves, loads the page again and starts the new
version; without the button the new version is used once every window and tab of CSEntry Web has been
closed. The applications and the data stay as they are. A new version that could not be downloaded
completely is not used at all: the one that is kept goes on, and the next attempt continues where the
download broke off.

Whoever copies a new version into the `web` folder does not have to stop the server. Browsers are
offered the folder only when nothing has changed in it for a minute (`UPDATE_DELAY`), so they do not
get half of it. A server that is started in the middle of a copy cannot know that: start it when the
copy is complete.

The server's window says when something in the `web` folder is wrong: which files are missing or cannot
be read, and when the engine's three files, which belong together, come from different builds. Browsers then
stay with the version that they have. A browser that has none yet does not start an engine of two builds, and
says why.

### The browser's storage

A browser may delete what a site has stored when the device runs short of space, and Safari deletes
it for a site that was not opened during seven days of use unless the site was added to the Home
Screen; what goes then is not only the copy of CSEntry Web but also the applications and the data.
CSEntry Web asks the browser to protect its storage when an application is installed or opened, the
browser decides that by itself (*Help › About CSEntry Web* says what it answered), and data that
must not be lost belongs on the server it is synchronized to, not only on the device.

### A plain web server

`npm start` needs nothing more: its server makes the list of the files to keep from what the page
really loads, every time a browser asks for it. Another web server that only hands out the `web`
folder needs that list as a file:

```sh
npm run build:pwa      # writes web/sw-files.js
```

Run it after every change of the `web` folder, before the folder is copied to the server, and copy
`sw.js` and `sw-files.js` last: a browser that finds the new list looks for the new files at once. (It
compares each one with the list and takes no version in which one is wrong, so in the other order it only
takes longer.) The file is made, never written by hand, and git ignores it. Without it CSEntry Web works
as before, but nothing is kept, and the start page says that the server gave no list. A browser that came
while the list was missing starts keeping CSEntry Web the first time it is opened after the list is there.

Let that server send `Cache-Control: no-cache` with the files, so that browsers ask each time whether one
has changed. When the engine's files do not fit together because the browser had kept an old one, **Try
again** gets all of them from the server anew. (At a plain `http` address other than `localhost` the page
cannot compare them before it starts the engine.)

Such a server offers no applications: the start page always says there that the server's applications
cannot be listed, and **Ask again** does not change that. An operator installs them from a folder or a
`.zip` file.

## What works

- **The life of a case**: adding one case after the other, modifying, inserting, deleting, finding and
  viewing cases; partial saves, and going on where one was left; case notes and field notes.
- **Forms and rosters**, also forms that repeat with rosters inside them: every type of field and every
  way of answering (text, date, radio buttons, check boxes, lists, combo box, slider, toggle button),
  tick marks, protected and persistent fields, inserting, deleting and sorting lines.
- **Applications that lead the operator and applications that the operator leads** (*system controlled*
  and *operator controlled*), with skips, refused values and messages.
- **Levels**: applications with more than one level, up to the twenty of CSPro-DS, and its independent
  levels.
- **Logic**: everything that the engine does by itself works as on other devices. That includes more
  than one form file (`enter`), external dictionaries, the functions of a userbar, `OnKey` and
  `OnChar`, settings, text files, reports, the paradata log, and programs that start each other
  (`execpff`, and `OnExit` of a PFF).
- **The engine's own pages**: question texts and help texts with links that run logic, HTML dialogs, pages
  that an application shows with `view` or `CS.UI`, the questionnaire viewer.
- **The device**: position, photo, signature, barcode, recordings to listen to, documents.
- **The settings of a PFF**: `StartMode`, `StartLevel`, `Key`, `AutoAdd`, `Lock`, `FullScreen`, `NoMenus`,
  `OperatorID`, `OnExit`, `ShowInApplicationListing` and the files that it names.

[docs/differences.md](docs/differences.md) says what is different from CSEntry on Windows, and what is not
there.

When the engine cannot go on (logic that ends the program, or an error that the engine did not expect),
the operator is told why, a new engine is started, and what was saved is kept. The case that was open is
lost from its last save on.

How this was checked:

- by the [tests](#tests), with three sample applications (git keeps one of them, Simple CAPI, in
  `storage/applications`) and with small applications made for them (`test/fixtures`);
- beside CSEntry 8.1.6 on Windows, by giving both programs the same keys and comparing the fields, the
  messages and the files afterwards;
- with the entry applications that the CSPro-DS fork uses to test its levels.

Not tried: a phone or a tablet; a GPS receiver, a camera and a finger or a pen (the tests give the
browser positions and picture files, and draw with the mouse); a server with CSWeb; a program that CSPro
7.7 itself compiled.

## Synchronization and other network requests

The functions and actions that synchronize with CSWeb (`syncconnect`, `syncdata`, `syncfile`, `syncapp`,
`syncmessage`, `CS.Sync`, and *File › Synchronize*) are those of the engine. The tests run them against a
pretend CSWeb that was written from the client's code; nothing here was tried with CSWeb itself.

A request ends with an error when the server has not answered within three minutes, or when a response
has stopped arriving for three minutes; a transfer that keeps moving has no limit. **Cancel** in the
progress window ends the request that is waiting, within about a second. When cases are sent or
received, a request that failed is made up to three more times, as in CSEntry on other devices. When the
access that was given at an earlier sign-in has expired it is renewed, and the operator signs in again only
when the server refuses that.

The browser's rules decide whether CSWeb can be reached:

- The simple way is one address for both: CSEntry Web at the root and CSWeb under a path of the same
  `https` address.
- On another address, CSWeb has to answer the browser's CORS questions for the client's methods and
  request headers (`content-type`, `authorization`, `if-none-match`, `content-encoding`, `cache-control`
  and those that begin with `x-csw-`), and also expose the response headers `x-csw-current-revision`,
  `x-csw-chunk-max-revision`, `x-csw-case-range-count`, `ETag` and `Content-MD5`. Without the first ones
  the server stores what was sent while the device reports "unable to read response from server". Without
  `Content-MD5` the files that an application downloads are not compared with the server's checksum.
- A page on `https` cannot call a CSWeb on plain `http` under an ordinary host name: the browser
  blocks the request.

## Limits

- **Every save writes each changed file whole, and all files are kept in memory.** With a data file of
  50 MB, saving a case took about 0.3 seconds on a desktop computer; with one of 500 MB it took about 2 seconds, and
  the page used up to 3.4 GB of memory. Applications with small data files do not notice it.
- **Logic that never ends** (an endless loop) stops the page, as it stops CSEntry; the browser then
  offers to close the page. What was saved before is kept.
- **The window is laid out for the screen of a computer.** There is no layout for a phone.
- **A damaged `.pen` is not always recognized.** The engine checks a `.pen` only loosely. Some damage
  makes the engine fail while it opens the application; CSEntry Web then starts a new engine and says
  so. Install the application again in that case.
- **The page itself speaks English.** What the engine asks and says is in the language of the browser when
  CSPro has it, or in the one that the application chooses.

## Tests

```sh
npm test            # the engine, the application library and the server, in Node: about a minute
npm run test:all    # that, and then the nine suites below, one after the other: 10 to 20 minutes
```

`npm test` runs the real engine in Node: it opens the applications of `test/fixtures` and the samples,
gives them what an operator would type, and looks at the forms, the messages and the stored cases. It
also tests, without a browser, whatever does not need one: how files are stored and what happens when that
fails, installing and updating, `.zip` files, the versions of `.pen` files that run, network requests and
synchronization, the server, and the list of the files that a browser keeps. The tests that need the engine
are skipped when it has not been built, and the tests of a sample application when it is not there.

The suites start servers and browsers of their own, with empty profiles and copies of the applications;
nothing of yours is touched.

| Suite | What is done in a headless Chrome or Edge |
|---|---|
| `npm run test:browser` | A walk through the whole program: Simple CAPI from installing it to finding a saved case after the page is loaded again; Popstan Census with programs that start each other; what logic asks of the device; an engine that fails. |
| `npm run test:fields` | What is typed or chosen is what is stored: numbers, dates, texts, lists, notes, input methods, right-to-left languages. |
| `npm run test:commands` | The commands of the menus, in the list of the cases and in a case, and the windows that an operator meets. |
| `npm run test:keys` | Working with the keyboard alone, and the keys that logic takes. |
| `npm run test:applications` | Installing, updating and removing applications; which ones are refused and what the operator reads. |
| `npm run test:pwa` | Installable; starts without a network; whole and faulty new versions. |
| `npm run test:updates` | The kept copy when the network, the server or the browser misbehave. |
| `npm run test:storage` | A full, silent, damaged or emptied storage; two tabs; downloads that break off. |
| `npm run test:defects` | Defects of saving that were found and corrected, with a browser that is ended by force. |

- Each file has a list of its parts at the top. Their names go after the command, for some of them only:
  `node test/browser/commands.mjs roster windows`.
- The parts of a suite run some at a time; `AT_ONCE=2` makes it two, for a slow computer.
- They look for Chrome or Edge in the usual places; the `CHROME` environment variable names another
  program. They have been run on Windows with Chrome and Edge.
- When a step fails, a picture of the page is left in the temporary folder and its path is printed.

The applications of `test/fixtures` come with their sources;
[test/fixtures/README.md](test/fixtures/README.md) says what they do and how to compile them again.

## Building the engine

`web/CSPro.js`, `web/CSPro.wasm` and `web/CSPro.data` are the built engine. Git keeps only the first one,
so the other two have to be built, or copied together with it from a computer that has them. To build them
(Emscripten, CMake, Ninja and a checkout of the fork are needed), see [wasm/README.md](wasm/README.md).

```sh
npm run build:wasm
```

## How it is put together

```
server.js, server/app.js      the server: static files (compressed for browsers that take that)
                              and the list of applications
server/precache.js            finds the files that a browser keeps: what the page loads
server/engine-files.js        whether the three files of the engine come from one build
web/index.html                the page: one <csentry-mfc-view> element
web/manifest.webmanifest      the name, the colors and the icons of CSEntry Web when it is installed
web/icons/                    the icon (icon.svg) and the PNG files that are made from it
web/sw.js                     the service worker: answers for the engine's pages, and keeps the
                              web application for starting without a network
web/CSPro.js .wasm .data      the engine (built from wasm/)
web/engine/
    cspro-engine.js           loads the engine; one session object; decides when files are saved
    file-store.js             the engine's files in the browser's storage
    files-lock.js             one page at a time works with the files
    web-views.js              the iframes that talk to the engine with CSProActionInvoker
    file-server.js            gives the service worker the files of the engine
    pwa.js                    what is kept of CSEntry Web, updates, installing (no drawing)
    app-library.js            installing, updating and removing applications
    application-files.js      reads PFF files and deployment specifications as the engine does
    zip.js                    reads .zip files
web/components/csentry-mfc-view/
    index.js                  the element: what happens when (the controller)
    app/                      what is drawn: forms, responses, cases and case tree, dialogs, menus,
                              the start page, what it says about applications that do not open
                              (load-problems.js) and about working without a network (pwa-view.js);
                              the keys that logic takes (logic-keys.js); the GPS receiver (gps.js)
    styles.js                 the look of the frame
wasm/                         the engine's build: bindings and platform layer in C++
tools/                        make-icons.mjs makes the PNG icons from icon.svg; build-pwa.mjs writes
                              the list of the files to keep for a plain web server
test/                         the tests in Node (*.test.mjs)
    browser/                  the tests in a browser, and the little that drives the browser
    fixtures/                 applications made for the tests
    helpers/                  an operator for the tests in Node, a pretend browser, storage, clock
docs/differences.md           CSEntry Web beside CSEntry on Windows
storage/applications/         the applications that the server offers (git keeps the sample Simple CAPI)
```

The engine decides everything about a case. The page asks it to do something (`session.command(...)`,
one at a time) and then shows where the engine says the case is (`session.engine.getCurrentPage()`).
While a command runs, the engine can ask the page for something and wait for the answer: a dialog, a
GPS reading. JSPI is what lets C++ code wait for the page without freezing it. Those requests arrive
in the `ui` object given to the session; the element's `_request` and `_notify` answer them, and
[wasm/src/WebApplicationInterface.cpp](wasm/src/WebApplicationInterface.cpp) is where they are sent.

### The engine's pages

The engine's own HTML (question text, dialogs, reports) is shown in iframes. The engine gives each
page an address under `/e/<session>/`, which only exists in the browser: the service worker receives
the request and asks the page that runs the engine for the content. Such a page talks to the engine
with `CSProActionInvoker`, as on other platforms; the copy of `action-invoker.js` that the engine
serves starts with a small bridge that finds the engine in the window that contains the iframe.

Such a page also asks for files at the root (`/action-invoker.js`, `/external/…`). Those are the
engine's files, and the service worker answers them from the engine too, because the `web` folder has
other files with some of the same names. Only what the engine does not have is asked of the server.

### The engine's files

The engine's files (applications and data) are in a file system in memory, and `/CSPro` is kept in
IndexedDB by [web/engine/file-store.js](web/engine/file-store.js). The engine never waits for the
browser's storage. The session saves what changed: before a command gives its answer, before a
question of the engine is shown to the operator, after an action of a page, every few seconds during a
command that runs for long, and when the page is hidden. The page asks before it is closed while a
case that was changed is open, or while something is not saved yet.

### An engine that fails

Three things end an engine for good: logic that cannot go on (the engine ends its program), a fault
in the engine's code, and an exception that the engine did not raise itself and that went through
it, after which nobody knows what state it is in. Nothing of that engine goes on then: what was waiting
for it ends with the error. The page starts a new engine, which goes on with the files of the first
one, also with those that the browser has not stored, and the start page says what happened. The
comment at the top of [web/engine/cspro-engine.js](web/engine/cspro-engine.js) has the details.

### What a browser keeps

The service worker also keeps the web application. The list of what to keep (`/sw-files.js`: the
address, the size and the SHA-256 of each file, and one version for all of them) is made by
[server/precache.js](server/precache.js) from what the page loads, starting at `index.html`; nobody
writes it by hand. The files of a version are in a cache of their own and are used only when every
one of them is there and is what the list says, so a page never gets files of two versions. A new
list is a new version: it is downloaded completely before it is used, and it takes over only when
the operator restarts, or when no page of CSEntry Web is open. The comment at the top of
[web/sw.js](web/sw.js) has the details.

For people who change files of the `web` folder: a page that is loaded again still shows the version
that the browser keeps. A moment later the start page says that a new version is ready, and **Restart
to update** takes it. Loading the page with `Shift` and the reload button takes all files from the
server at once.

## Older files in this repository

This version replaced the server-side engine and the earlier user interface. Files of the earlier
version are still in the repository and are not used by `npm start`:

- at the root: `server-api.js`, `cspro-api-routes.js`, `cspro-wasm-service.js` (they load the engine
  on the server; the engine that is now in `web/` does not fit them), `CSPro.js`, `CSPro.wasm`,
  `CSPro.data`, `CMakeLists.txt.bak`, `build/` and `cspro-dev/` (the earlier engine and its sources);
- in `web/`: `action-invoker.js`, `cspro-runtime.js`, `cspro-api-client.js`, `dialogs/`, `css/`,
  `external/`, `sqlite3/`, `sqlite-settings-store.js`, `csentry-mfc-view.js.bak`;
- in `web/components/csentry-mfc-view/`: `engine/`, `handlers/`, `loaders/`, `modifyMode/`,
  `renderers/`, `utils/`, and `tickMarks/` except its `styles.js`, which the page loads at every
  start (`styles.js` of the element imports it).

`web/csentry-mfc-view-modular.js` still works: it exports the new element.
