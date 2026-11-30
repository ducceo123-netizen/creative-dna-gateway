import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { hash, V2Error } from './core.ts';
import { HISTORY_PREFIX, MAX_HISTORY_DOCUMENT_BYTES, encodeHistoryDocument, decodeHistoryDocument } from './history-codec.ts';

const rejected=(error:unknown)=>error instanceof V2Error&&error.code==='HISTORY_INTEGRITY';
const envelope=(raw:Buffer,patch:Record<string,unknown>={})=>HISTORY_PREFIX+JSON.stringify({encoding:'gzip',utf8Bytes:raw.length,sha256:hash(raw),data:gzipSync(raw).toString('base64'),...patch});

test('history codec preserves exact JSON bytes/key order/Unicode and uses compression only when smaller',()=>{
 for(const value of [{x:1},{value:'你好 🌱 \u0000'.repeat(2000),z:[1,true,null],a:{last:'first'}},{schemaVersion:HISTORY_PREFIX,value:'an ordinary field marker is not an envelope'},{bytes:randomBytes(80).toString('base64')}]){
  const plain=JSON.stringify(value),encoded=encodeHistoryDocument(plain);assert.equal(decodeHistoryDocument(encoded),plain);assert.deepEqual(JSON.parse(decodeHistoryDocument(encoded)),value);assert.ok(Buffer.byteLength(encoded)<=Buffer.byteLength(plain));assert.equal(hash(decodeHistoryDocument(encoded)),hash(plain));
 }
 const short='{"x":1}';assert.equal(encodeHistoryDocument(short),short);assert.equal(decodeHistoryDocument(short),short);
 assert.ok(encodeHistoryDocument(JSON.stringify({rules:'Actual retained canonical text. '.repeat(1000)})).startsWith(HISTORY_PREFIX));
});

test('legacy canonical JSON and bounds are enforced without accepting unsafe or ambiguous snapshots',()=>{
 for(const value of ['', 'null','[]','1','{"x":1,"x":2}','{ "x": 1 }','{"__proto__":{}}','{"x":1e999}',HISTORY_PREFIX+'{}','uid-v2-history-gzip/2:{}'])assert.throws(()=>decodeHistoryDocument(value),rejected);
 const oversized=JSON.stringify({x:'x'.repeat(MAX_HISTORY_DOCUMENT_BYTES)});assert.throws(()=>encodeHistoryDocument(oversized),rejected);assert.throws(()=>decodeHistoryDocument(oversized),rejected);
 let nested:any={};for(let i=0;i<66;i++)nested={child:nested};assert.throws(()=>encodeHistoryDocument(JSON.stringify(nested)),rejected);
});

test('tampered metadata, base64, gzip, CRC, UTF-8 and decoded length fail closed',()=>{
 const raw=Buffer.from(JSON.stringify({text:'same exact JSON '.repeat(100)}));
 for(const patch of [{encoding:'deflate'},{utf8Bytes:0},{utf8Bytes:MAX_HISTORY_DOCUMENT_BYTES+1},{utf8Bytes:raw.length-1},{utf8Bytes:raw.length+1},{sha256:'0'.repeat(64)},{data:'!!!!'},{data:'Zg==='},{data:gzipSync(raw).toString('base64')+'\n'},{unknown:true}])assert.throws(()=>decodeHistoryDocument(envelope(raw,patch)),rejected);
 const gz=gzipSync(raw);gz[gz.length-5]^=1;assert.throws(()=>decodeHistoryDocument(envelope(raw,{data:gz.toString('base64')})),rejected);
 assert.throws(()=>decodeHistoryDocument(envelope(Buffer.from([0x7b,0x22,0x78,0x22,0x3a,0x22,0xff,0x22,0x7d]))),rejected);
 const bomb=Buffer.from(JSON.stringify({payload:'x'.repeat(MAX_HISTORY_DOCUMENT_BYTES+100)}));assert.throws(()=>decodeHistoryDocument(envelope(bomb,{utf8Bytes:100})),rejected);
 const encoded=envelope(raw);assert.throws(()=>decodeHistoryDocument(encoded+' '),rejected);
});
