// Generate the macOS .icns from the app's PNG icon. png2icons is pure JavaScript, so this works on
// the Linux runner where the macOS package is built (there is no `iconutil` there).
const fs = require('node:fs');
const path = require('node:path');
const png2icons = require('png2icons');

const input = fs.readFileSync(path.join(__dirname, '..', 'assets', 'images', 'icon.png'));
const output = png2icons.createICNS(input, png2icons.BICUBIC, 0);
if (!output) throw new Error('Could not build icon.icns from assets/images/icon.png');
fs.writeFileSync(path.join(__dirname, 'icon.icns'), output);
console.log('[desktop] wrote icon.icns');
