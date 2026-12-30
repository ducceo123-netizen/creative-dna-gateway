/** Read-only local audit. The optional final argument identifies the exact unpacked folder. */
import {spawnSync} from 'node:child_process';
import {basename, dirname, resolve} from 'node:path';
import {validateOnepagePackagePaths} from '../supabase/functions/_shared/onepage-packaging.ts';
const [archive,line,slug,section,folder]=process.argv.slice(2);
if(!archive||!line||!slug||(section!=='gtk'&&section!=='faq')) throw new Error('Usage: archive.zip "Product Line" product_line gtk|faq [unpacked-folder]');
const read=spawnSync('python3',['-c',`import sys,json,zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
 bad=z.testzip()
 if bad: raise ValueError('ZIP CRC mismatch: '+bad)
 print(json.dumps(z.namelist()))`,archive],{encoding:'utf8',maxBuffer:16*1024*1024});
if(read.status!==0)throw new Error(read.stderr||'Unable to inspect archive');
const result=validateOnepagePackagePaths(JSON.parse(read.stdout),line,slug,section);
// Compare only canonical entry names, without extracting anything. Paths stay on this host.
function checkFolder() {
  const root = 'Onepage - '+line;
  const directory = resolve(folder || resolve(dirname(archive),root));
  if (basename(directory) !== root) return {status:'FOLDER_MISMATCH'};
  const match = spawnSync('python3',['-c',`import pathlib,sys,json,zipfile
directory = pathlib.Path(sys.argv[2])
if directory.is_symlink(): sys.exit(2)
if not directory.exists(): sys.exit(3)
names = json.loads(sys.argv[3])
if {p.name for p in directory.iterdir() if p.name != '.DS_Store'} != {n.split('/')[1] for n in names}: sys.exit(2)
with zipfile.ZipFile(sys.argv[1]) as z:
 for name in names:
  p = directory / name.split('/')[1]
  if p.is_symlink() or not p.is_file() or p.stat().st_size != z.getinfo(name).file_size: sys.exit(2)
  with p.open('rb') as f, z.open(name) as src:
   while True:
    block=src.read(65536)
    if f.read(65536) != block: sys.exit(2)
    if not block: break
`,archive,directory,JSON.stringify(result.expected)],{encoding:'utf8'});
  if (match.status !== 0) return {status:match.status === 3 ? 'FOLDER_MISSING' : 'FOLDER_MISMATCH'};
  const target = directory.split('/').map(encodeURIComponent).join('/').replaceAll('(', '%28').replaceAll(')', '%29');
  return {status:'MATCHES_ARCHIVE_BYTES',folder_link:'[Mở thư mục materials]('+target+')'};
}
const materials = result.status==='VALID_NAMES_ONLY' ? checkFolder() : {status:'ARCHIVE_INVALID'};
console.log(JSON.stringify({...result,archive,archive_crc:'PASSED',image_decode_and_revision:'NOT_VERIFIED',materials},null,2));
process.exitCode=result.status==='VALID_NAMES_ONLY' && (!folder || materials.status==='MATCHES_ARCHIVE_BYTES') ? 0 : 1;
