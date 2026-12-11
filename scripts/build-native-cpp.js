#!/usr/bin/env node
/**
 * Poket Star POS — C++ Native Suite Builder & Packager
 * Builds or packages the modern C++17/C++20 Win32 native terminal engine.
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const rootDir = path.resolve(__dirname, '..');
const srcNativeDir = path.join(rootDir, 'src_native');

console.log('=== POKET STAR POS | C++ NATIVE ENGINE BUILDER ===');

// 1. Ensure required files exist
const requiredCppFiles = [
  'main.cpp',
  'pos_engine.hpp',
  'CMakeLists.txt',
  'Makefile',
  'resources.rc',
  'app.manifest',
  'app.ico',
  'compile.bat'
];

for (const file of requiredCppFiles) {
  const p = path.join(srcNativeDir, file);
  if (!fs.existsSync(p)) {
    console.warn(`[WARN] Missing expected C++ file: ${file}`);
  }
}

// 2. Check for C++ compiler
function isCommandAvailable(cmd) {
  try {
    execSync(`which ${cmd} || where ${cmd}`, { stdio: 'ignore' });
    return true;
  } catch (e) {
    return false;
  }
}

const hasGcc64 = isCommandAvailable('x86_64-w64-mingw32-g++');
const hasWindres = isCommandAvailable('x86_64-w64-mingw32-windres');

if (hasGcc64 && hasWindres) {
  console.log('[STEP] Cross-compiler detected. Compiling PoketStar-POS-CPP.exe...');
  try {
    execSync('x86_64-w64-mingw32-windres resources.rc -O coff -o resources.o', { cwd: srcNativeDir, stdio: 'inherit' });
    execSync('x86_64-w64-mingw32-g++ -std=c++17 -O2 -s main.cpp resources.o -o ../PoketStar-POS-CPP.exe -lws2_32 -lshell32 -ladvapi32 -static-libgcc -static-libstdc++', { cwd: srcNativeDir, stdio: 'inherit' });
    console.log('[SUCCESS] Successfully compiled PoketStar-POS-CPP.exe!');
  } catch (err) {
    console.warn('[WARN] C++ compilation notice:', err.message);
  }
} else {
  console.log('[INFO] MinGW cross-compiler not in environment — packaging complete C++ project source for 1-click Windows compilation.');
}

// 3. Package C++ Source & Project into PoketStar-POS-CPP-Engine.zip
console.log('[STEP] Packaging PoketStar-POS-CPP-Engine.zip...');
const zipFiles = [
  { src: 'src_native/main.cpp', dest: 'src/main.cpp' },
  { src: 'src_native/pos_engine.hpp', dest: 'src/pos_engine.hpp' },
  { src: 'src_native/CMakeLists.txt', dest: 'CMakeLists.txt' },
  { src: 'src_native/Makefile', dest: 'Makefile' },
  { src: 'src_native/resources.rc', dest: 'src/resources.rc' },
  { src: 'src_native/app.manifest', dest: 'src/app.manifest' },
  { src: 'src_native/app.ico', dest: 'src/app.ico' },
  { src: 'compile-cpp.bat', dest: 'compile-cpp.bat' },
  { src: 'CPP_NATIVE_ENGINE.md', dest: 'README-CPP.md' },
  { src: 'index.html', dest: 'index.html' },
  { src: 'products.json', dest: 'products.json' },
  { src: 'users.json', dest: 'users.json' }
];

const zipOutPath = path.join(rootDir, 'PoketStar-POS-CPP-Engine.zip');

try {
  const AdmZip = require('adm-zip');
  const zip = new AdmZip();
  for (const f of zipFiles) {
    const fullSrc = path.join(rootDir, f.src);
    if (fs.existsSync(fullSrc)) {
      zip.addLocalFile(fullSrc, path.dirname(f.dest) === '.' ? '' : path.dirname(f.dest), path.basename(f.dest));
    }
  }
  zip.writeZip(zipOutPath);
  console.log(`[SUCCESS] Created PoketStar-POS-CPP-Engine.zip via AdmZip (${(fs.statSync(zipOutPath).size / 1024 / 1024).toFixed(2)} MB)`);
} catch (e) {
  // Fallback to python3
  try {
    const scriptLines = [
      'import zipfile, os',
      `with zipfile.ZipFile(r"${zipOutPath}", "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:`
    ];
    for (const f of zipFiles) {
      const src = path.resolve(rootDir, f.src);
      if (fs.existsSync(src)) {
        scriptLines.push(`    z.write(r"${src}", r"${f.dest}")`);
      }
    }
    execSync(`python3 -c '${scriptLines.join('\n')}'`, { cwd: rootDir, stdio: 'inherit' });
    console.log(`[SUCCESS] Created PoketStar-POS-CPP-Engine.zip via Python3 (${(fs.statSync(zipOutPath).size / 1024 / 1024).toFixed(2)} MB)`);
  } catch (pyErr) {
    console.warn('[WARN] Zip creation notice:', pyErr.message);
  }
}

// 4. Copy zip to web/ and dist/
if (fs.existsSync(zipOutPath)) {
  const webDir = path.join(rootDir, 'web');
  const distDir = path.join(rootDir, 'dist');
  if (!fs.existsSync(webDir)) fs.mkdirSync(webDir, { recursive: true });
  if (!fs.existsSync(distDir)) fs.mkdirSync(distDir, { recursive: true });

  fs.copyFileSync(zipOutPath, path.join(webDir, 'PoketStar-POS-CPP-Engine.zip'));
  fs.copyFileSync(zipOutPath, path.join(distDir, 'PoketStar-POS-CPP-Engine.zip'));
  console.log('[SUCCESS] Replicated C++ engine package to /web and /dist directories.');
}
