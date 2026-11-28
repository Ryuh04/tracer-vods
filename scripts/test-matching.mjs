// Quick check of title -> player / map matching:  node scripts/test-matching.mjs
import { mapFromTitle, playerFromTitle } from '../api/src/youtube.mjs';
const titles = process.argv.slice(2).length ? process.argv.slice(2) : [
  'Kevster Busan',
  'Kevster POV vs Twisted Minds (Suravasa) [Stage 1 Grand Finals]',
  'Proper Ilios',
  'OWCS Grand Finals - Proper POV on Busan',
  'Day 2 highlights Busan',
  'Hanbin Lijiang Tower',
  'Random video on Busan',
  'LIP POV Samoa',
];
for (const t of titles) console.log(t.padEnd(66), '=>', playerFromTitle(t), '|', mapFromTitle(t));
