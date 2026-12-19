const fs = require('fs');
const lines = fs.readFileSync('css/style.css', 'utf8').split(/\r?\n/);
const targets = [1599, 2424, 2950, 3351, 3520, 3984, 4512, 5569, 5586, 5769, 5791, 5821, 6090, 1301];
for (const n of targets) {
  console.log('--- around line ' + n + ' ---');
  for (let i = n - 7; i <= n + 2; i++) {
    if (lines[i - 1] !== undefined) console.log(i + ': ' + lines[i - 1].trim().slice(0, 110));
  }
}
