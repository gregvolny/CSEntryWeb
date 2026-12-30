#!/usr/bin/env node
// Builds the CSPro engine for the browser and installs it in ../web: CSPro.js, CSPro.wasm and CSPro.data. These three
// belong together, and the last line of CSPro.js says which other two are its own (see ../server/engine-files.js).
//
//     node wasm/build.mjs [options]            (or: npm run build:wasm -- [options])
//
//     --debug              a debug build (large and slow; assertions on)
//     --clean              configure again from nothing
//     --jobs <n>           how many compilers run at once (default: the number of processors)
//     --build-dir <dir>    where the object files go (default: a folder in the temporary directory)
//     --no-install         build without copying the result to ../web
//
// What it needs, and where it looks:
//
//     Emscripten 7 or later    the EMSDK environment variable (the folder that emsdk was installed in)
//     CMake                    on the PATH
//     Ninja                    on the PATH, or the NINJA environment variable (the program itself)
//     the engine's sources     ../../cspro-dev/cspro, or the CSPRO_DIR environment variable: a checkout of
//                              https://github.com/gregvolny/CSPro-DS (the sources are not modified)
//     the third-party          <checkout>/third_party/prebuilt/lib/wasm; the checkout's BUILD.md says where
//     libraries for WASM       to download them
//
// The object files are not put next to the sources because there are thousands of them, which a
// folder that is synchronized (OneDrive, Dropbox) handles badly. The first build takes a long time
// (about 800 files); later builds only compile what changed.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ENGINE_FILES as outputs, ENGINE_SCRIPT, nameFilesOfBuild } from '../server/engine-files.js';

const wasmDirectory = path.dirname(fileURLToPath(import.meta.url));
const webDirectory = path.resolve(wasmDirectory, '..', 'web');

function fail(message) {
    console.error(`\nbuild.mjs: ${message}\n`);
    process.exit(1);
}

function parseArguments(args) {
    const options = { debug: false, clean: false, install: true, jobs: os.availableParallelism?.() ?? os.cpus().length, buildDirectory: null };

    for( let i = 0; i < args.length; ++i ) {
        const argument = args[i];
        const value = () => args[++i] ?? fail(`${argument} needs a value.`);

        if( argument === '--debug' ) options.debug = true;
        else if( argument === '--clean' ) options.clean = true;
        else if( argument === '--no-install' ) options.install = false;
        else if( argument === '--jobs' ) options.jobs = Math.max(1, parseInt(value(), 10) || 1);
        else if( argument === '--build-dir' ) options.buildDirectory = path.resolve(value());
        else fail(`Unknown option: ${argument}`);
    }

    return options;
}

function findProgram(names, extraCandidates = []) {
    const extensions = ( process.platform === 'win32' ) ? ['.exe', '.bat', '.cmd', ''] : [''];
    const directories = ( process.env.PATH || '' ).split(path.delimiter).filter(Boolean);

    for( const candidate of extraCandidates.filter(Boolean) ) {
        if( fs.existsSync(candidate) )
            return candidate;
    }

    for( const directory of directories ) {
        for( const name of names ) {
            for( const extension of extensions ) {
                const candidate = path.join(directory, name + extension);

                if( fs.existsSync(candidate) && fs.statSync(candidate).isFile() )
                    return candidate;
            }
        }
    }

    return null;
}

function run(program, args, environment) {
    const result = spawnSync(program, args, { stdio: 'inherit', env: environment });

    if( result.error )
        fail(`${program} could not be run: ${result.error.message}`);

    if( result.status !== 0 )
        fail(`${path.basename(program)} failed (exit code ${result.status}).`);
}

const options = parseArguments(process.argv.slice(2));

// --- the tools
const emsdk = process.env.EMSDK;

if( !emsdk )
    fail('Set the EMSDK environment variable to the folder of the Emscripten SDK (https://emscripten.org/docs/getting_started/downloads.html).');

const toolchainFile = path.join(emsdk, 'upstream', 'emscripten', 'cmake', 'Modules', 'Platform', 'Emscripten.cmake');

if( !fs.existsSync(toolchainFile) )
    fail(`EMSDK (${emsdk}) has no Emscripten in it: ${toolchainFile} does not exist. Run "emsdk install latest" and "emsdk activate latest" there.`);

const emscriptenVersion = fs.readFileSync(path.join(emsdk, 'upstream', 'emscripten', 'emscripten-version.txt'), 'utf8').replace(/["\s]/g, '');

if( !( parseInt(emscriptenVersion, 10) >= 7 ) )
    fail(`EMSDK (${emsdk}) has Emscripten ${emscriptenVersion}, and the engine needs version 7 or later.`);

const cmake = findProgram(['cmake']) ?? fail('CMake was not found on the PATH.');
const ninja = findProgram(['ninja'], [process.env.NINJA, ( process.platform === 'win32' ) ? 'C:\\ninja\\ninja.exe' : null]) ??
              fail('Ninja was not found. Put it on the PATH or set the NINJA environment variable to the program.');

// --- the sources
const csproDirectory = path.resolve(process.env.CSPRO_DIR || path.join(wasmDirectory, '..', '..', 'cspro-dev', 'cspro'));

if( !fs.existsSync(path.join(csproDirectory, 'zEntryO', 'CoreEntryEngineInterface.h')) )
    fail(`The engine's sources were not found in ${csproDirectory}. Clone https://github.com/gregvolny/CSPro-DS (branch dev) next to this repository, or set CSPRO_DIR to its cspro folder.`);

const prebuiltDirectory = path.resolve(csproDirectory, '..', 'third_party', 'prebuilt', 'lib', 'wasm');

if( !fs.existsSync(path.join(prebuiltDirectory, 'libbzip2.a')) )
    fail(`The third-party libraries for WASM are missing from ${prebuiltDirectory}. BUILD.md in the checkout says where to download them (the "wasm" archive of the release that third_party/prebuilt/libraries.json names).`);

// --- configure
const configuration = options.debug ? 'Debug' : 'Release';
const buildDirectory = options.buildDirectory || process.env.CSENTRYWEB_BUILD_DIR ||
                       path.join(os.tmpdir(), 'csentryweb-wasm', configuration.toLowerCase());

const environment = { ...process.env, EMSDK: emsdk, EM_CONFIG: process.env.EM_CONFIG || path.join(emsdk, '.emscripten') };

if( options.clean )
    fs.rmSync(buildDirectory, { recursive: true, force: true });

fs.mkdirSync(buildDirectory, { recursive: true });

console.log(`Engine sources : ${csproDirectory}`);
console.log(`Build folder   : ${buildDirectory}`);
console.log(`Configuration  : ${configuration}, Emscripten ${emscriptenVersion}, ${options.jobs} jobs\n`);

// What the build folder was configured for. CMake notices by itself when a CMakeLists.txt changes, but
// not when it would be started with other options now, or when the compiler is another one.
const recordFile = path.join(buildDirectory, 'csentryweb-build.json');
const asked = { emscriptenVersion, toolchainFile, configuration, csproDirectory, prebuiltDirectory };
let configured = null;

try {
    configured = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
}

catch {
    // a new folder, or one whose configuration failed
}

if( configured && ( configured.emscriptenVersion !== asked.emscriptenVersion || configured.toolchainFile !== asked.toolchainFile ) ) {
    fail(`${buildDirectory} holds what another compiler has made (Emscripten ${configured.emscriptenVersion}, ${configured.toolchainFile}). ` +
         'Run the build again with --clean.');
}

if( !fs.existsSync(path.join(buildDirectory, 'build.ninja')) || JSON.stringify(configured) !== JSON.stringify(asked) ) {
    fs.rmSync(recordFile, { force: true });

    run(cmake, [
        '-G', 'Ninja',
        `-DCMAKE_MAKE_PROGRAM=${ninja}`,
        `-DCMAKE_TOOLCHAIN_FILE=${toolchainFile}`,
        `-DCMAKE_BUILD_TYPE=${configuration}`,
        `-DCSPRO_DIR=${csproDirectory}`,
        `-DTHIRD_PARTY_PREBUILT_LIB_DIR=${prebuiltDirectory}`,
        '-S', wasmDirectory,
        '-B', buildDirectory
    ], environment);

    fs.writeFileSync(recordFile, JSON.stringify(asked, null, 4));
}

// --- build
run(cmake, ['--build', buildDirectory, '--target', 'CSPro', '--parallel', String(options.jobs)], environment);

for( const name of outputs ) {
    if( !fs.existsSync(path.join(buildDirectory, name)) )
        fail(`The build did not produce ${name}.`);
}

// (also in the build folder, so that files which are copied from there are recognized too)
const contents = Object.fromEntries(outputs.map(name => [name, fs.readFileSync(path.join(buildDirectory, name))]));
const script = nameFilesOfBuild(contents);

if( !script.equals(contents[ENGINE_SCRIPT]) )
    fs.writeFileSync(path.join(buildDirectory, ENGINE_SCRIPT), script);

// --- install
if( options.install ) {
    fs.mkdirSync(webDirectory, { recursive: true });

    for( const name of outputs ) {
        fs.copyFileSync(path.join(buildDirectory, name), path.join(webDirectory, name));
        const size = fs.statSync(path.join(webDirectory, name)).size;
        console.log(`installed ${name} (${( size / 1048576 ).toFixed(1)} MB)`);
    }

    console.log(`\nThe engine is in ${webDirectory}. Run "npm test" to check it, "npm start" to use it.`);
}
