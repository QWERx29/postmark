const fs = require('fs');
const lines = fs.readFileSync('css/style.css', 'utf8').split(/\r?\n/);
const targets = [585, 608, 681, 693, 1170, 1173, 1301, 2066, 3538, 3780, 4875, 4930, 4952, 5189, 5838, 5931, 6155, 6355, 6597, 6709];
for (const n of targets) {
  console.log('--- around line ' + n + ' ---');
  for (let i = n - 6; i <= n + 3; i++) {
    if (lines[i - 1] !== undefined) console.log(i + ': ' + lines[i - 1].trim().slice(0, 110));
  }
}
