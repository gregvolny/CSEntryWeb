#!/usr/bin/env node
// Makes the PNG icons of CSEntry Web from the drawing web/icons/icon.svg.
//
//     node tools/make-icons.mjs
//
// The PNG files are part of the repository: nothing runs this script by itself, and "npm start"
// does not need it. It is here for making the files again after the drawing has changed.
//
// The drawing is rendered by a headless Chrome or Edge, the one that the browser tests use
// (test/browser/chrome.mjs; the CHROME environment variable names another program). The browser
// gets an empty profile of its own and contacts no other computer.
//
//     icon-32.png, icon-48.png              the icon of the tab
//     icon-192.png, icon-512.png            the icons of the installed application
//     icon-maskable-512.png                 the same for devices that cut the icon to a shape of
//                                           their own: the background fills the square, and the
//                                           mark is smaller, inside the part that is never cut off
//     apple-touch-icon-180.png              for the home screen of an iPhone or iPad, which rounds
//                                           the corners itself and shows no transparency

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchChrome, sleep } from '../test/browser/chrome.mjs';

const iconsDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'icons');

/**
 * The files: the width and height in pixels; whether the background fills the whole square (no
 * rounded corners); and the size of the mark, where 1 is as drawn.
 *
 * A maskable icon may be cut down to the circle around its middle whose radius is 40 % of the
 * width: 205 of the 512 of the drawing. The mark as drawn reaches 188, and 158 at 0.84, which
 * leaves a margin.
 */
const ICONS = [
    { file: 'icon-32.png', size: 32 },
    { file: 'icon-48.png', size: 48 },
    { file: 'icon-192.png', size: 192 },
    { file: 'icon-512.png', size: 512 },
    { file: 'icon-maskable-512.png', size: 512, fullBleed: true, markScale: 0.84 },
    { file: 'apple-touch-icon-180.png', size: 180, fullBleed: true }
];

// runs in the browser: draws the SVG at a size and gives the PNG file as a data URL
const RENDER = `async (svgText, { size, fullBleed = false, markScale = 1 }) => {
    const drawing = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    const svg = drawing.documentElement;
    const plate = drawing.getElementById('plate');
    const mark = drawing.getElementById('mark');

    if( svg.nodeName !== 'svg' || !plate || !mark )
        throw new Error('The drawing needs the parts with the ids "plate" and "mark".');

    const [, , width, height] = svg.getAttribute('viewBox').split(/\\s+/).map(Number);

    if( fullBleed )
        plate.removeAttribute('rx');

    if( markScale !== 1 )
        mark.setAttribute('transform', 'translate(' + width / 2 + ' ' + height / 2 + ') scale(' + markScale + ') translate(' + -width / 2 + ' ' + -height / 2 + ')');

    svg.setAttribute('width', size);
    svg.setAttribute('height', size);

    const image = new Image();

    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(drawing));
    await image.decode();

    const canvas = document.createElement('canvas');

    canvas.width = size;
    canvas.height = size;
    canvas.getContext('2d').drawImage(image, 0, 0, size, size);

    return canvas.toDataURL('image/png');
}`;

const svgText = fs.readFileSync(path.join(iconsDirectory, 'icon.svg'), 'utf8');
const profileDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'csentryweb-icons-'));

let page = null;
let exitCode = 0;

try {
    page = await launchChrome({ profileDirectory });

    for( const icon of ICONS ) {
        const dataUrl = await page.evaluate(`( ${RENDER} )(${JSON.stringify(svgText)}, ${JSON.stringify(icon)})`);
        const png = Buffer.from(dataUrl.substring(dataUrl.indexOf(',') + 1), 'base64');

        // what a PNG file starts with: its signature, then the width and the height in the first chunk
        if( png.readUInt32BE(0) !== 0x89504E47 || png.readUInt32BE(16) !== icon.size || png.readUInt32BE(20) !== icon.size )
            throw new Error(`The browser did not give a PNG picture of ${icon.size} by ${icon.size} for ${icon.file}.`);

        fs.writeFileSync(path.join(iconsDirectory, icon.file), png);
        console.log(`${icon.file}  ${icon.size} x ${icon.size}, ${png.length} bytes`);
    }
}

catch( error ) {
    console.error(error.message);
    exitCode = 1;
}

await page?.quit().catch(() => { });

// (the browser's processes still have files of the profile open for a moment)
for( let attempt = 0; attempt < 40 && fs.existsSync(profileDirectory); ++attempt ) {
    try {
        fs.rmSync(profileDirectory, { recursive: true, force: true });
    }

    catch {
        await sleep(250);
    }
}

process.exit(exitCode);
