// Prints an ADMIN_PASSWORD_HASH for .env.
// Usage: npm run hash-password            (prompts, input hidden)
//        printf '%s' 'secret' | npm run hash-password --silent

import { hashPassword } from '../src/auth.js';

async function readPassword() {
  if (!process.stdin.isTTY) {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  }
  process.stderr.write('Admin password: ');
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise((resolve) => {
    let pw = '';
    process.stdin.on('data', (buf) => {
      for (const ch of buf.toString('utf8')) {
        if (ch === '\r' || ch === '\n') {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stderr.write('\n');
          return resolve(pw);
        }
        if (ch === '\u0003') process.exit(130);
        if (ch === '\u007f') pw = pw.slice(0, -1);
        else pw += ch;
      }
    });
  });
}

const pw = await readPassword();
if (pw.length < 12) {
  console.error('Use at least 12 characters.');
  process.exit(1);
}
console.log(await hashPassword(pw));
