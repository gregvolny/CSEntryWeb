/** What the engine is told about the browser, which logic (getos) and the log of an application get to see. */

import assert from 'node:assert/strict';
import test from 'node:test';

import { nameOfBrowser } from '../web/engine/cspro-engine.js';

const CHROME = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0';

for( const [name, userAgent] of [
    ['Chrome 159 (Windows)', `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Safari/537.36`],
    ['Chrome 159 (Android)', `Mozilla/5.0 (Linux; Android 10; K) ${CHROME} Mobile Safari/537.36`],
    ['Chrome 159 (macOS)', `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${CHROME} Safari/537.36`],
    ['Chrome 159 (ChromeOS)', `Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${CHROME} Safari/537.36`],
    ['Chrome 159 (Linux)', `Mozilla/5.0 (X11; Linux x86_64) ${CHROME} Safari/537.36`],
    ['Chrome 159 (iPhone)', 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/159.0.7000.10 Mobile/15E148 Safari/604.1'],
    // (an iPad, too, says that its system is like that of a Mac)
    ['Chrome 159 (iPad)', 'Mozilla/5.0 (iPad; CPU OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/159.0.7000.10 Mobile/15E148 Safari/604.1'],
    ['Edge 159 (Windows)', `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Safari/537.36 Edg/159.0.0.0`],
    ['Edge 159 (Android)', `Mozilla/5.0 (Linux; Android 10; K) ${CHROME} Mobile Safari/537.36 EdgA/159.0.0.0`],
    ['Opera 140 (Windows)', `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Safari/537.36 OPR/140.0.0.0`],
    ['Samsung Internet 31 (Android)', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/31.0 Chrome/150.0.0.0 Mobile Safari/537.36'],
    ['Firefox 151 (Windows)', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:151.0) Gecko/20100101 Firefox/151.0'],
    ['Firefox 151 (Android)', 'Mozilla/5.0 (Android 16; Mobile; rv:151.0) Gecko/151.0 Firefox/151.0'],
    ['Safari 26 (macOS)', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15'],
    ['Safari 26 (iPhone)', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1'],
    ['Node.js 26', 'Node.js/26'],
    // (an application on the Home Screen of an iPhone does not say that it is Safari)
    ['Browser (iPhone)', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'],
    ['Browser', 'something else'],
    ['Browser', undefined]
] ) {
    test(`${userAgent ?? 'nothing'} is ${name}`, () => {
        assert.equal(nameOfBrowser(userAgent), name);
    });
}
