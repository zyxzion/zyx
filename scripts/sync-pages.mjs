// 把 public/ 同步复制到 docs/ 并写入 .nojekyll，供 GitHub Pages 发布
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'public');
const DST = path.join(ROOT, 'docs');

fs.rmSync(DST, { recursive: true, force: true });
fs.cpSync(SRC, DST, { recursive: true });
fs.writeFileSync(path.join(DST, '.nojekyll'), '', 'utf-8');
console.log(`Synced ${SRC} -> ${DST} (with .nojekyll)`);
