// How the page deals with the versions of CSEntry Web that the browser downloads (web/engine/pwa.js): which of them
// it offers to the operator, and which one it asks to take over. A stand-in plays the browser here, because it can
// have events happen in an order that a real one only has by chance, within a few milliseconds. What a real browser
// does with all of it is seen by test/browser/pwa.mjs and test/browser/updates.mjs.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

const ACTIVATE = 'csentry-activate';

/** A service worker, as the page sees it. One without a version is a script that knows nothing of CSEntry Web. */
class Worker extends EventTarget {
    constructor(version) {
        super();
        this.version = version;
        this.state = 'installing';
        this.asked = [];

        // whether it has its files, and why not
        this.complete = true;
        this.problem = null;
    }

    postMessage({ type }, ports = []) {
        this.asked.push(type);

        if( type !== ACTIVATE && this.version !== undefined )
            ports[0]?.postMessage({ type, version: this.version, files: 1, complete: this.complete, problem: this.problem });
    }

    becomes(state) {
        this.state = state;
        this.dispatchEvent(new Event('statechange'));
    }

    get wasAskedToTakeOver() {
        return this.asked.includes(ACTIVATE);
    }
}

/** What a browser knows of the workers of a site. (Its own names: "active", "waiting" and "installing".) */
class Registration extends EventTarget {
    constructor(active) {
        super();
        this.active = active;
        this.waiting = null;
        this.installing = null;
        this.onServer = null;
    }

    /** The browser asks the server for a newer version. */
    async update() {
        if( this.onServer )
            this.finds(this.onServer);

        this.onServer = null;
    }

    finds(worker) {
        this.installing = worker;
        this.dispatchEvent(new Event('updatefound'));
    }

    /** A version has all its files. The one that waited is given up, which the browser says a moment earlier. */
    hasAll(worker, { inBetween = () => { } } = { }) {
        this.waiting?.becomes('redundant');
        inBetween();
        this.waiting = worker;
        this.installing = null;
        worker.becomes('installed');
    }

    /** The version that waits begins to take over. */
    takesOver() {
        const worker = this.waiting;

        this.waiting = null;
        this.active = worker;
        worker.becomes('activating');
    }
}

/** Lets everything happen that does not wait for a time. */
async function settle() {
    for( let round = 0; round < 20; ++round )
        await new Promise(resolve => setImmediate(resolve));
}

describe('the versions of CSEntry Web that the page offers, and the one that it asks to take over', () => {
    const replaced = ['window', 'document', 'navigator', 'location'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
    let imported = 0;
    let registration, services, loadedAgain, offered, pwa;

    before(() => {
        for( const [name] of replaced )
            Object.defineProperty(globalThis, name, { value: undefined, writable: true, configurable: true });
    });

    after(() => {
        for( const [name, descriptor] of replaced ) {
            delete globalThis[name];

            if( descriptor )
                Object.defineProperty(globalThis, name, descriptor);
        }
    });

    // a page of version A, which is kept
    beforeEach(async t => {
        const running = new Worker('A');

        running.state = 'activated';
        registration = new Registration(running);
        services = Object.assign(new EventTarget(), { controller: running, getRegistration: async () => registration });
        loadedAgain = 0;
        offered = 0;

        globalThis.window = new EventTarget();
        globalThis.document = { };
        globalThis.navigator = { serviceWorker: services };
        globalThis.location = { href: 'https://data.example/', reload: () => ++loadedAgain };

        // (a page has the module once: another address is another one)
        pwa = await import(`../web/engine/pwa.js?page=${++imported}`);
        pwa.events.addEventListener('updatewaiting', () => ++offered);

        await pwa.start();
        assert.equal(pwa.getState().status, 'ready');
    });

    const isOffered = () => pwa.getState().status === 'update-waiting';

    it('offers a new version when it has all its files, once', async () => {
        const next = new Worker('B');

        registration.finds(next);
        await settle();
        assert.equal(isOffered(), false, 'while it is downloaded');

        registration.hasAll(next);
        await settle();
        assert.equal(isOffered(), true);
        assert.equal(offered, 1);
        assert.equal(next.wasAskedToTakeOver, false, 'only the operator has it take over');
    });

    it('offers nothing when the server went back to the version that runs', async () => {
        const next = new Worker('B');

        registration.onServer = next;

        const looked = pwa.checkForUpdate();

        await settle();
        registration.hasAll(next);
        assert.equal(await looked, true);
        assert.equal(isOffered(), true);

        // the server has version A again, which the browser takes for one more new version
        const same = new Worker('A');

        registration.onServer = same;

        const lookedAgain = pwa.checkForUpdate();

        await settle();
        registration.hasAll(same);
        assert.equal(await lookedAgain, false);
        assert.equal(isOffered(), false);
        assert.equal(pwa.getState().status, 'ready');
        assert.equal(offered, 1);
    });

    it('does not offer a worker that is not one of CSEntry Web: it could not be asked to take over', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const empty = new Worker();

        registration.finds(empty);
        registration.hasAll(empty);

        for( let attempt = 0; attempt < 5; ++attempt ) {
            await settle();
            assert.equal(isOffered(), false);
            t.mock.timers.tick(5000);
        }

        await settle();
        assert.equal(isOffered(), false);
        assert.ok(empty.asked.length > 1, 'it was asked more than once: a busy one may take a while');
    });

    it('asks the version that waits to take over, and loads the page again when it has done so', async t => {
        t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });

        const next = new Worker('B');

        registration.finds(next);
        registration.hasAll(next);
        await settle();

        pwa.applyUpdate();
        await settle();
        assert.equal(next.wasAskedToTakeOver, true);
        assert.equal(loadedAgain, 0);

        registration.takesOver();
        services.dispatchEvent(new Event('controllerchange'));
        assert.equal(loadedAgain, 1);
    });

    it('asks a still newer version when that takes the place of the one that waited, just when the operator says so', async t => {
        t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });

        // (the operator is a moment earlier, or comes when the one is given up and the other one does not wait yet)
        for( const isEarlier of [true, false] ) {
            const next = new Worker(`B${isEarlier}`);
            const newest = new Worker(`C${isEarlier}`);

            registration.finds(next);
            registration.hasAll(next);
            registration.finds(newest);
            await settle();

            if( isEarlier ) {
                pwa.applyUpdate().catch(() => { });
                await settle();
                assert.equal(next.wasAskedToTakeOver, true);
            }

            registration.hasAll(newest, { inBetween: () => {
                if( !isEarlier )
                    pwa.applyUpdate().catch(() => { });
            } });

            await settle();
            t.mock.timers.tick(1000);
            assert.equal(newest.wasAskedToTakeOver, true, isEarlier ? 'the operator was earlier' : 'the operator came in between');

            t.mock.timers.tick(60000);
            await settle();
        }
    });

    it('asks no other version while the one that it asked takes over: Chrome would let that one wait for minutes', async t => {
        t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });

        const next = new Worker('B');
        const newest = new Worker('C');

        registration.finds(next);
        registration.hasAll(next);
        registration.finds(newest);
        await settle();

        pwa.applyUpdate();
        await settle();
        registration.takesOver();
        registration.hasAll(newest);
        t.mock.timers.tick(1000);
        assert.equal(newest.wasAskedToTakeOver, false);

        services.dispatchEvent(new Event('controllerchange'));
        assert.equal(loadedAgain, 1);
    });

    it('says so when the version that was asked does not take over, and asks no one after that', async t => {
        t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });

        const next = new Worker('B');
        const newest = new Worker('C');

        registration.finds(next);
        registration.hasAll(next);
        await settle();

        const asked = assert.rejects(pwa.applyUpdate(), /^Error: The new version did not take over\. Close every window of CSEntry Web and open it again\.$/);

        await settle();
        t.mock.timers.tick(20000);
        await asked;

        registration.finds(newest);
        registration.hasAll(newest);
        t.mock.timers.tick(1000);
        await settle();
        assert.equal(newest.wasAskedToTakeOver, false);

        // another window of CSEntry Web has it take over: this page goes on, and says that it is behind
        registration.takesOver();
        services.controller = newest;
        services.dispatchEvent(new Event('controllerchange'));
        await settle();
        assert.equal(loadedAgain, 0);
        assert.equal(isOffered(), true);
    });

    it('says on the start page, and in "About", that this device starts without a network when the new version has its files, whatever the one that runs has', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        // (elements that know nothing but their text)
        globalThis.Node = class { };
        globalThis.document.createTextNode = text => Object.assign(new Node(), { textContent: text });

        globalThis.document.createElement = () => Object.assign(new Node(), {
            textContent: '', dataset: { }, style: { }, setAttribute() { }, addEventListener() { },
            append(child) { this.textContent += child.textContent; }
        });

        const { PwaView } = await import('../web/components/csentry-mfc-view/app/pwa-view.js');
        const view = new PwaView({ getSession: () => null, changed() { }, canShowPagesAgain() { } });
        const shown = () => view.buildStatus().map(element => element.textContent).join();

        // the first visit: the server got a newer version while the files were downloaded, and they do not fit any more
        Object.assign(registration.active, { complete: false, problem: 'changed' });
        view.start();
        await settle();
        assert.equal(shown(), 'CSEntry Web needs its server to start: the server has a newer version, which is being looked for.');
        assert.match(await view.aboutText(), /version A, 1 files, not complete \(the server has a newer version, which is being looked for\)\./);

        const before = JSON.stringify(view.statusShown());
        const next = new Worker('B');

        registration.finds(next);
        registration.hasAll(next);
        await settle();
        assert.equal(shown(), 'CSEntry Web starts without a network on this device.');
        assert.match(await view.aboutText(), /version A, 1 files, not complete \(the new version is\)\.\nA new version of CSEntry Web is ready: it is used after "Restart to update" on the start screen\./);
        assert.notEqual(JSON.stringify(view.statusShown()), before, 'the start page is built again');

        delete globalThis.Node;
    });
});
