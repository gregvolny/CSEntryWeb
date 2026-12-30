// What an application asks of the device: who the operator is, a language, a photo, a signature, a
// barcode, a document, a position, the userbar. In which language it begins. And what a page of an
// application asks of the page around it: whether it may use CSPro at all, the clipboard, its size,
// another page.
//
// The application of the first part is test/fixtures/Capture, made for these tests: each of its fields
// takes its value, before the operator sees it, from one function of logic (Capture.ent.apc), so that
// the field shows what the function gave. The tests answer what the engine asks as a page would.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';

import { findFile } from '../web/engine/file-server.js';
import { NO, Operator, tablesOf, YES } from './helpers/entry.mjs';
import { createRecordingUi, currentField, isEngineBuilt, openSession, readFolder, repositoryDirectory, where, withoutNextCase } from './helpers/session.mjs';
import { PretendBrowser } from './helpers/pages.mjs';
import { png } from './helpers/pictures.mjs';

const fixtureDirectory = path.join(repositoryDirectory, 'test', 'fixtures', 'Capture');

const DIRECTORY = '/CSPro/csentry/Capture';
const PFF = `${DIRECTORY}/Capture.pff`;

const needsTheEngine = { skip: !isEngineBuilt() && 'the engine has not been built (npm run build:wasm)', timeout: 60000 };


describe('Capture (functions of logic that need the device)', needsTheEngine, () => {
    let session, library, ui, browser;

    // what the engine showed in its own dialogs
    const shown = { textInputs: [], choices: [], messages: [] };

    // the language that the pretend operator chooses
    let language = 'English';

    const dialogAnswers = {
        'text-input': input => {
            shown.textInputs.push(input.title);
            return { textInput: 'TESTER' };
        },

        choice: input => {
            shown.choices.push({ title: input.title, captions: input.choices.map(choice => choice.caption) });
            return { index: input.choices.find(choice => choice.caption === language).index };
        },

        errmsg: input => {
            shown.messages.push(input.message);
            return { index: input.buttons[input.defaultButtonIndex ?? 0].index };
        }
    };

    before(async () => {
        ui = createRecordingUi();
        ({ session, library } = await openSession({ ui }));

        // what a device gets: the program and the file that starts it
        await library.installFiles('Capture', readFolder(fixtureDirectory).filter(file => /\.(pen|pff)$/i.test(file.path)).map(withoutNextCase));

        browser = new PretendBrowser(session);

        ui.answers.htmlDialog = payload => browser.showDialog(payload, input => {
            const answer = dialogAnswers[payload.name];

            if( typeof answer !== 'function' )
                throw new Error(`The test has no answer for the dialog ${payload.name}: ${JSON.stringify(input)}`);

            return answer(input);
        });
    });

    afterEach(() => browser.assertNoFailures());

    after(async () => {
        await session?.close();
    });

    const field = () => currentField(session.engine.getCurrentPage());

    /** Goes on from the field that the engine is on, with the value that it has. */
    const advance = () => session.command('setFieldValueAndAdvance', field().alphaValue);

    /** The question text of the field that the engine is on, without its markup. */
    function questionText() {
        const html = new TextDecoder().decode(session.module.getVirtualFile(field().questionTextUrl).content);

        return html.replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    }

    it('asks who the operator is when the file that starts the application does not say', async () => {
        assert.equal(await session.command('initApplication', PFF), true);
        assert.deepEqual(shown.textInputs, ['Operator ID']);

        const info = session.engine.getApplicationInfo();

        assert.equal(info.description, 'Capture');
        assert.equal(info.hasMultipleLanguages, true);
    });

    it('shows the question text in the language that the operator chooses', async () => {
        assert.equal(await session.command('start'), true);
        assert.equal(where(session.engine.getCurrentPage()), 'VISIT_ID[1]');
        assert.match(questionText(), /The number of the visit/);
        assert.equal(session.engine.getApplicationInfo().currentLanguage, 'EN');

        language = 'Français';

        await session.command('changeLanguage');

        assert.deepEqual(shown.choices, [{ title: 'Select a Language', captions: ['English', 'Français'] }]);
        assert.match(questionText(), /Le numéro de la visite/);

        // (the page draws the forms anew when this has changed, because their texts can be others too)
        assert.equal(session.engine.getApplicationInfo().currentLanguage, 'FR');
    });

    it('takes a photo: the page writes the picture where the engine says, and logic has it', async () => {
        ui.answers.captureImage = payload => {
            session.writeFile(payload.outputPath, png(640, 480));
            return true;
        };

        const page = await session.command('setFieldValueAndAdvance', '7');

        assert.equal(where(page), 'PHOTO_RESULT[1]');
        assert.equal(currentField(page).alphaValue, 'photo 640 x 480');
        assert.match(questionText(), /Une photographie de la maison/);

        const [request] = ui.requestsOfType('captureImage');

        assert.equal(request.action, 'photo');
        assert.equal(request.message, 'Photograph the house');
        assert.match(request.outputPath, /\.jpg$/);

        // the engine took the picture in and removed the file; logic saved it with the application, as a JPEG
        assert.equal(session.exists(request.outputPath), false);
        assert.deepEqual([...session.readFile(`${DIRECTORY}/photo.jpg`).subarray(0, 3)], [0xFF, 0xD8, 0xFF]);
    });

    it('shows the userbar that logic made, and runs the function of its button', async () => {
        const userbar = session.engine.getUserbar();

        assert.equal(userbar.shown, true);
        assert.deepEqual(userbar.items.map(({ index, type, text, hasAction }) => ({ index, type, text, hasAction })),
                         [{ index: 0, type: 'button', text: 'Hello', hasAction: true }]);

        // the page was told when logic changed it
        assert.deepEqual(ui.noticesOfType('userbar').at(-1), userbar);

        await session.command('runUserbarFunction', 0);

        assert.deepEqual(shown.messages, ['The userbar works']);
        assert.equal(where(session.engine.getCurrentPage()), 'PHOTO_RESULT[1]');

        // (the text of a button is not one that the operator can write)
        session.engine.setUserbarFieldText(0, 'Bye');
        assert.deepEqual(session.engine.getUserbar(), userbar);
    });

    it('has no functions OnKey and OnChar in its logic: the page is told so, and a key stays what it is', async () => {
        const { hasOnKey, hasOnChar } = session.engine.getApplicationInfo();

        assert.deepEqual({ hasOnKey, hasOnChar }, { hasOnKey: false, hasOnChar: false });
        assert.deepEqual(await session.command('runOnKey', 65), { value: 65, hasRequest: false });
        assert.deepEqual(await session.command('runOnChar', 97), { value: 97, hasRequest: false });
    });

    it('takes a signature', async () => {
        ui.answers.captureImage = payload => {
            session.writeFile(payload.outputPath, png(480, 200, [255, 255, 255]));
            return true;
        };

        const page = await advance();

        assert.equal(where(page), 'SIGNATURE_RESULT[1]');
        assert.equal(currentField(page).alphaValue, 'signature 480 x 200');

        const request = ui.requestsOfType('captureImage')[1];

        assert.equal(request.action, 'signature');
        assert.equal(request.message, 'Sign here');
        assert.match(request.outputPath, /\.png$/);

        assert.equal(session.exists(request.outputPath), false);
        assert.deepEqual([...session.readFile(`${DIRECTORY}/signature.png`).subarray(0, 4)], [0x89, 0x50, 0x4E, 0x47]);
    });

    it('reads a barcode: logic gets the text that the page gives', async () => {
        ui.answers.barcodeRead = () => '0123456789012';

        const page = await advance();

        assert.equal(where(page), 'BARCODE_RESULT[1]');
        assert.equal(currentField(page).alphaValue, '0123456789012');
        assert.deepEqual(ui.requestsOfType('barcodeRead'), [{ message: 'Scan the barcode of the house' }]);
    });

    it('gives logic a document that the operator chose: the page copies it to the engine\'s files', async () => {
        const document = { path: `${session.info.directories.temporary.replace(/\/+$/, '')}/documents-test/notes.txt`, name: 'notes.txt' };

        ui.answers.selectDocument = () => {
            session.writeFile(document.path, new TextEncoder().encode('Three rooms.'));
            return [document];
        };

        const page = await advance();

        assert.equal(where(page), 'DOCUMENT_RESULT[1]');
        assert.deepEqual(JSON.parse(currentField(page).alphaValue), document);
        assert.deepEqual(ui.requestsOfType('selectDocument'), [{ mimeTypes: ['text/plain'], multiple: false }]);
    });

    it('reads a position for the action that takes one, with the time to wait in milliseconds', async () => {
        ui.answers.gpsRead = () => '38.889248000;-77.050636000;-1;-1;12.500000000;101530';

        const page = await advance();

        assert.equal(where(page), 'POSITION_RESULT[1]');

        // what a reading does not have (the height, the satellites) is left out
        const position = JSON.parse(currentField(page).alphaValue);

        assert.deepEqual(position.coords, { latitude: 38.889248, longitude: -77.050636, accuracy: 12.5 });
        assert.equal(position.readTime, 101530);
        assert.equal(typeof position.timestamp, 'number');

        // logic asked: CS.Geolocation.getCurrentPosition(timeout := 5000, desiredAccuracy := 50)
        assert.deepEqual(ui.requestsOfType('gpsRead'), [{ waitTime: 5000, accuracy: 50 }]);
    });

    it('tells logic about the device, the language and the operator', async () => {
        ui.answers['notify:isNetworkConnected'] = () => true;

        const page = await advance();

        assert.equal(where(page), 'DEVICE_RESULT[1]');

        // (the engine says 20, as on Android, wherever it is not on Windows)
        assert.equal(currentField(page).alphaValue, 'os 20; language FR; connected 1; operator TESTER');
    });

    it('saves the case with what the functions gave', async () => {
        assert.equal(await advance(), null);

        // what CSEntry does at the end of a case
        await session.command('onStop');

        assert.deepEqual(session.engine.getSequentialCaseIds().map(entry => entry.key), ['007']);

        const [{ photo_result, signature_result, barcode_result, device_result }] = ( await tablesOf(session.readFile(`${DIRECTORY}/Capture Data.csdb`)) ).capture_rec;

        assert.deepEqual([photo_result, signature_result, barcode_result, device_result],
                         ['photo 640 x 480', 'signature 480 x 200', '0123456789012', 'os 20; language FR; connected 1; operator TESTER']);
    });

    it('tells logic when there is no picture: the operator took none, or the page wrote none', async () => {
        const pictures = ui.requestsOfType('captureImage').length;

        // the operator closes the window of the photo; a page says yes to the signature and writes nothing
        ui.answers.captureImage = payload => ( payload.action === 'signature' );

        assert.equal(await session.command('start'), true);

        let page = await session.command('setFieldValueAndAdvance', '8');

        assert.equal(where(page), 'PHOTO_RESULT[1]');
        assert.equal(currentField(page).alphaValue, 'no photo');

        page = await advance();

        assert.equal(where(page), 'SIGNATURE_RESULT[1]');
        assert.equal(currentField(page).alphaValue, 'no signature');
        assert.equal(ui.requestsOfType('captureImage').length, pictures + 2);

        await session.command('requestStop');

        if( session.engine.getState().started )
            await session.command('onStop');

        assert.equal(session.engine.getState().started, false);
    });
});


describe('The language of the operator', needsTheEngine, () => {
    /** An operator whose browser is set to a language; options: see Operator.open. */
    function open(t, language, application, options) {
        Object.defineProperty(navigator, 'language', { value: language, configurable: true });
        t.after(() => delete navigator.language);

        // (the modal dialog is a question about a value, and the prompt the one for the operator's ID)
        return Operator.open(t, application, { localeLanguage: '', answers: { modalDialog: () => YES, prompt: () => 'TESTER' }, ...options });
    }

    // most browsers say the country too; the messages of CSPro are in seven languages, and in English for all others
    const OUT_OF_RANGE = {
        'fr-FR': 'ATTENTION: Hors valeurs valides! Accepter cette valeur pour SEX?',
        fr: 'ATTENTION: Hors valeurs valides! Accepter cette valeur pour SEX?',
        'pt-BR': 'ADVERTÊNCIA: Fora de faixa! Aceita esse valor para SEX?',
        'en-US': 'WARNING: Out of range! Accept this value for SEX?',
        'de-DE': 'WARNING: Out of range! Accept this value for SEX?'
    };

    for( const [language, question] of Object.entries(OUT_OF_RANGE) ) {
        it(`is that of the browser (${language}): CSPro asks its own questions in it`, async t => {
            const operator = await open(t, language, 'Numbers');

            await operator.fill({ HOUSE: 1, SEX: 7 });
            assert.deepEqual(operator.questions(), [question]);
        });
    }

    it('is that of the browser: an application that has its texts in it begins with them', async t => {
        const seen = { };

        for( const language of ['fr-FR', 'en-US', 'de-DE'] ) {
            const operator = await open(t, language, 'Capture');

            seen[language] = [operator.engine.getApplicationInfo().currentLanguage, operator.words(operator.page.questionTextUrl)];
        }

        // (nobody has translated it into German: the first language counts)
        assert.deepEqual(seen, {
            'fr-FR': ['FR', 'Le numéro de la visite'],
            'en-US': ['EN', 'The number of the visit'],
            'de-DE': ['', 'The number of the visit']
        });
    });

    it('is the one that the start file names, whatever the browser says', async t => {
        const pff = '[Run Information]\nVersion=CSPro 8.1\nAppType=Entry\n\n[Files]\nApplication=.\\Capture.pen\n\n[Parameters]\nLanguage=FR\n';
        const operator = await open(t, 'en', 'Capture', { pff: 'French.pff', extraFiles: [{ path: 'French.pff', data: new TextEncoder().encode(pff) }] });

        assert.equal(operator.engine.getApplicationInfo().currentLanguage, 'FR');
        assert.equal(operator.words(operator.page.questionTextUrl), 'Le numéro de la visite');
    });
});


describe('A page of an application', needsTheEngine, () => {
    /** A case of Keep, and pages that the operator lets in: at the address of its question text, when no other is given. */
    async function openPages(t, extraFiles = []) {
        const operator = await Operator.open(t, 'Keep', { extraFiles, answers: { modalDialog: () => YES, 'notify:blockingDialog': () => YES } });
        const browser = new PretendBrowser(operator.session);

        /** A page with the Action Invoker as CS; what is posted to it is in its list of messages. */
        const openPage = (options, url = operator.page.questionTextUrl) => {
            const page = browser.openPage(url, options);

            page.messages = [];
            page.window.postMessage = (message, targetOrigin) => page.messages.push({ message, targetOrigin });
            page.run('var CS = new CSProActionInvoker();');

            return page;
        };

        return { operator, openPage };
    }

    /** What an action gives, as an object of the test (that of the page belongs to the page's own JavaScript). */
    const resultOf = async result => JSON.parse(JSON.stringify(await result ?? null));

    it('gets nothing of CSPro when the operator does not let it in, who is asked once for each page', async t => {
        const { operator: { ui }, openPage } = await openPages(t);
        const page = openPage();
        const isRefused = error => /^The user denied access to the Action Invoker/.test(error.message);

        const question = {
            title: 'Allow Access?',
            message: 'A web page or program is attempting to access CSPro functionality, which can include access to data or to files on your device. ' +
                     'Do you want to allow this? You should only allow this if you trust this source.',
            type: 4 // "Yes" and "No"
        };

        // (an action that waits asks in another way than one that does not: that can only use the browser's own box)
        const answer = button => ui.answers.modalDialog = ui.answers['notify:blockingDialog'] = () => button;
        const questions = () => [...ui.requestsOfType('modalDialog'), ...ui.noticesOfType('blockingDialog')];

        answer(NO);
        await assert.rejects(page.run(`CS.Settings.putValueAsync({ key: 'lamp', value: 'on' })`), isRefused);
        assert.deepEqual(questions(), [question]);

        // the answer is for the whole page, whatever it tries afterwards
        answer(YES);
        await assert.rejects(page.run(`CS.Settings.putValueAsync({ key: 'lamp', value: 'on' })`), isRefused);
        assert.throws(() => page.run(`CS.Settings.putValue({ key: 'lamp', value: 'on' })`), isRefused);
        assert.equal(questions().length, 1);

        // another page is another question
        assert.throws(() => openPage().run(`CS.Settings.getValue({ key: 'lamp' })`), /No setting exists with the key 'lamp'/);
        assert.deepEqual(questions(), [question, question]);
        assert.equal(ui.noticesOfType('blockingDialog').length, 1);
    });

    it('opens another page and gives it something, and waits until the operator has left it', async t => {
        const help = new TextEncoder().encode('<p>How to count a house</p>');
        const { operator, openPage } = await openPages(t, [{ path: 'help.html', data: help }]);
        const { session, ui } = operator;
        const steps = [];

        ui.answers.view = async ({ url, modal }) => {
            const shown = openPage({ }, url);
            const isHelp = Buffer.from(findFile(session, { url })?.content ?? []).equals(help);

            steps.push([isHelp ? 'the help is there' : `${url} is not the help`, modal, await resultOf(shown.run('CS.UI.getInputData()'))]);
            await new Promise(resolve => setTimeout(resolve, 20));

            shown.close();
            steps.push('the operator leaves it');

            return true;
        };

        const page = openPage();

        await page.run(`CS.UI.viewAsync({ path: 'help.html', inputData: { house: 7 } })`);
        steps.push('the page goes on');
        assert.deepEqual(steps, [['the help is there', true, { house: 7 }], 'the operator leaves it', 'the page goes on']);

        // an action that does not wait: the page around it shows what it can, and nobody waits for the operator
        page.run(`CS.UI.view({ url: 'https://example.org/help' })`);
        assert.deepEqual(ui.noticesOfType('view'), [{ url: 'https://example.org/help', modal: false }]);

        assert.throws(() => page.run(`CS.UI.view({ path: 'missing.html' })`), /The file does not exist: .*missing\.html/);
        assert.equal(ui.noticesOfType('view').length, 1, 'the operator sees a page that is not there');
    });

    it('opens another page without waiting for it, and what it gives to that page is still there when the page asks', async t => {
        const help = new TextEncoder().encode('<p>How to count a house</p>');
        const { operator: { ui }, openPage } = await openPages(t, [{ path: 'help.html', data: help }]);
        const page = openPage();

        page.run(`CS.UI.view({ path: 'help.html', inputData: { house: 8 } })`);
        page.run(`CS.UI.view({ path: 'help.html' })`);

        // the action is long over when the page around it opens these two
        const opened = ui.noticesOfType('view').map(({ url, inputData }) => openPage({ inputData }, url));
        const given = [];

        for( const each of [...opened, page] )
            given.push(await resultOf(each.run('CS.UI.getInputData()')));

        assert.deepEqual(given, [{ house: 8 }, null, null], 'the house is for the first of them only');

        // nor is it for a page that the first of them shows, and gives nothing, while it waits for the operator
        ui.answers.view = async ({ url }) => {
            given.push(await resultOf(openPage({ }, url).run('CS.UI.getInputData()')));

            return true;
        };

        await opened[0].run(`CS.UI.viewAsync({ path: 'help.html' })`);
        assert.deepEqual(given.slice(3), [null], 'the house of the page that shows it');
    });

    it('gets what is on the clipboard, or an error, and puts something there', async t => {
        const { operator: { ui }, openPage } = await openPages(t);
        const page = openPage();
        const isRefused = error => /The clipboard cannot be read here\./.test(error.message);

        // the browser does not let the page around it look
        await assert.rejects(page.run('CS.Clipboard.getTextAsync()'), isRefused);

        ui.answers.clipboardGetText = () => 'one\ntwo';
        assert.equal(await page.run('CS.Clipboard.getTextAsync()'), 'one\ntwo');

        // (a browser does not give it at once)
        assert.throws(() => page.run('CS.Clipboard.getText()'), isRefused);

        page.run(`CS.Clipboard.putText({ text: 'three' })`);
        assert.deepEqual(ui.noticesOfType('clipboardPutText'), [{ text: 'three' }]);
    });

    it('knows how large it can be and how large it is, and asks for another size', async t => {
        const { operator: { ui }, openPage } = await openPages(t);
        const wanted = [];

        ui.answers['notify:getMaxDisplaySize'] = () => ({ width: 800, height: 600 });

        const page = openPage({
            getDisplayOptions: () => ({ width: 300, height: 200 }),
            setDisplayOptions: options => wanted.push(options) > 0
        });

        assert.deepEqual(await resultOf(page.run('CS.UI.getMaxDisplayDimensions()')), { width: 800, height: 600 });
        assert.deepEqual(await resultOf(page.run('CS.UI.getDisplayOptions()')), { width: 300, height: 200 });
        assert.equal(page.run('CS.UI.setDisplayOptions({ width: 500, resizable: false })'), true);
        assert.deepEqual(wanted, [{ width: 500, resizable: false }]);

        // a page that has no window of its own, as a question text, has no size to be changed
        const text = openPage();

        assert.equal(text.run('CS.UI.getDisplayOptions()'), undefined);
        assert.equal(text.run('CS.UI.setDisplayOptions({ width: 500 })'), false);
    });

    it('says which devices it wants to use, and the browser asks the operator for them itself', async t => {
        const { operator: { ui }, openPage } = await openPages(t);
        const page = openPage();
        const allow = permissions => page.run(`CS.UI.setWebViewOptions({ permissions: ${JSON.stringify(permissions)} })`);

        assert.equal(allow(['camera', 'geolocation', 'microphone', 'web_storage']), undefined);
        assert.equal(allow('camera'), undefined);
        assert.throws(() => allow(['camera', 'smell']), /Unknown permission: smell/);

        // (the one question is whether the page may use CSPro at all)
        assert.deepEqual([...ui.requests, ...ui.notices].map(({ type }) => type), ['blockingDialog']);
    });

    it('closes its window, and says what came of it, where it has a window of its own', async t => {
        const { openPage } = await openPages(t);
        const results = [];
        const open = () => openPage({ onClose: result => results.push(result) });

        assert.equal(open().run('CS.UI.closeDialog({ result: { house: 7 } })'), true);
        assert.equal(open().run('CS.UI.closeDialog()'), true);
        assert.deepEqual(results, ['{"house":7}', null]);

        assert.equal(openPage().run('CS.UI.closeDialog({ result: 1 })'), false);
    });

    it('gets the last position that is known, without waiting for one', async t => {
        const { operator: { ui }, openPage } = await openPages(t);
        const page = openPage();
        const readLast = () => resultOf(page.run('CS.Geolocation.getLastPosition()'));

        assert.equal(await readLast(), null);

        // (latitude, longitude, altitude, satellites, accuracy and time, as gps.js writes them; -1 is what a browser does not know)
        ui.answers['notify:gpsReadLast'] = () => '14.93;-23.51;-1;-1;12.5;101530';
        assert.deepEqual(( await readLast() ).coords, { latitude: 14.93, longitude: -23.51, accuracy: 12.5 });
        assert.deepEqual(ui.requestsOfType('gpsRead'), [], 'nobody waits for the device');
    });

    it('sends a message to another page, or to the one on top, and is told when there is none', async t => {
        const { openPage } = await openPages(t);
        const page = openPage();
        const other = openPage();

        const { webViewId, webViews } = await resultOf(page.run('CS.UI.enumerateWebViews()'));

        assert.deepEqual(webViews.map(view => view.webViewId).sort(), [page.view.id, other.view.id].sort());
        assert.equal(webViewId, page.view.id);

        other.run(`CS.UI.postWebMessage({ message: 'to the first', webViewId: ${page.view.id}, targetOrigin: 'http://localhost' })`);
        page.run(`CS.UI.postWebMessage({ message: 'to the one on top' })`);

        assert.deepEqual(page.messages, [{ message: 'to the first', targetOrigin: 'http://localhost' }]);
        assert.deepEqual(other.messages, [{ message: 'to the one on top', targetOrigin: '*' }]);

        assert.throws(() => page.run(`CS.UI.postWebMessage({ message: 'to nobody', webViewId: 99999 })`), /No web view exists with ID '99999'/);
    });
});
