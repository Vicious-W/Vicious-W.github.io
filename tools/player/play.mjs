// Sends moves to the game and prints where the pictures are. See HOW.md.
const [moves, ...rest] = process.argv.slice(2);
const every = rest.map((a) => a.match(/^--every=(.+)$/)?.[1]).find(Boolean);
if (!moves) { console.log('usage: node play.mjs "wait 3; press K 1" [--every=0.5]     (see HOW.md)'); process.exit(1); }
const r = await fetch('http://127.0.0.1:5192/', { method: 'POST', body: JSON.stringify({ moves, every }) }).catch(() => null);
console.log(r ? await r.text() : 'The game is not running. Tell whoever asked you to play.');
