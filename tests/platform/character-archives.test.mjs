import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {test} from 'node:test'
import {crc32,deflateSync,gzipSync,gunzipSync,inflateSync} from 'node:zlib'
import {SetupError} from '../../services/character-download.mjs'
import {checkPython} from '../../services/character-head/index.mjs'
import {motionParts} from '../../services/character-motion/index.mjs'
import {packArchive,packPng,repackArchive} from '../../services/character-tools/archive.mjs'
import {pythonFailure,verifiedOutput} from '../../services/character-tools/results.mjs'

test('motion uses fixed XYZ composition, signed zeros and continuous rotations without SciPy',async t=>{
  const {available,python}=await checkPython({modules:['numpy']})
  if(!available)return t.skip('NumPy is not installed')
  execFileSync(python,['-IB','-c',`
import runpy
import numpy as np
m=runpy.run_path('services/character-motion/convert.py')
angles=np.zeros((2,4,3),dtype=np.float32)
angles[:,1]=[90,90,0]
angles[:,2]=[0,0,-90]
angles[:,3,0]=[179,-179]
q=m['rotations'](angles)
assert np.allclose(q[0,0],[-2**-.5,0,0,2**-.5])
assert np.allclose(q[0,1],[.5,-.5,.5,.5])
assert np.allclose(q[0,2],[0,0,2**-.5,2**-.5])
assert np.all((q[1]*q[0]).sum(axis=-1)>0)
assert np.allclose((q*q).sum(axis=-1),1)
zero=m['rotations'](np.zeros((1,2,3)))[0,1]
assert zero.tolist()==[0.,0.,0.,1.]
assert not np.signbit(zero).any()
angles[0,0,1]=1
try:
    m['rotations'](angles)
except ValueError:
    pass
else:
    raise AssertionError('animated root would be lost')
`])
})

test('repacking normalizes the container only and never accepts a substitute model',()=>{
  const raw=Buffer.from('synthetic channel'.repeat(500))
  const other=gzipSync(raw,{level:1})
  for(const [key,level] of [
    ['Runtime/posing/skin-v1.bin',6],['Runtime/head/conform-v1.bin',2],
    ['Runtime/dna/assembly-v1.bin',7],['Runtime/epic/eyes/picker.bin',4],
    ['Runtime/epic/makeup/CatEye.bin',6]
  ]){
    const canonical=repackArchive(key,other)
    assert.equal(canonical[9],19)
    assert.deepEqual(canonical,packArchive(raw,level))
    assert.deepEqual(gunzipSync(canonical),raw)
    assert.throws(()=>verifiedOutput(key,other),SetupError)
    assert.throws(()=>verifiedOutput(key,other.subarray(0,14)),SetupError)
  }
  const table=blob=>Buffer.from('export const count=2\nexport const packed="'+blob.toString('base64')+'"\n')
  const solver='Tables/posing/solver-data.js'
  assert.deepEqual(repackArchive(solver,table(other)),table(packArchive(raw,9)))
  assert.throws(()=>verifiedOutput(solver,table(other)),SetupError)
  assert.equal(repackArchive('Runtime/motion/Idle.fmo',other),undefined)
})

test('PNG repacking normalizes IDAT compression only and rejects malformed or substitute PNGs',()=>{
  const sig=Buffer.from([137,80,78,71,13,10,26,10])
  const chunk=(type,data)=>{
    const out=Buffer.alloc(12+data.length)
    out.writeUInt32BE(data.length,0)
    out.write(type,4,4,'ascii')
    data.copy(out,8)
    out.writeUInt32BE(crc32(out.subarray(4,8+data.length))>>>0,8+data.length)
    return out
  }
  const ihdr=Buffer.alloc(13)
  ihdr.writeUInt32BE(4,0)
  ihdr.writeUInt32BE(4,4)
  ihdr[8]=8;ihdr[9]=6 // 8-bit RGBA
  const raw=Buffer.alloc(4*(1+4*4),7)
  for(let y=0;y<4;y++)raw[y*(1+16)]=0
  const zlib1=deflateSync(raw,{level:1})
  const zlib9=deflateSync(raw,{level:9})
  const pngA=Buffer.concat([sig,chunk('IHDR',ihdr),chunk('IDAT',zlib1.subarray(0,8)),chunk('IDAT',zlib1.subarray(8)),chunk('IEND',Buffer.alloc(0))])
  const pngB=Buffer.concat([sig,chunk('IHDR',ihdr),chunk('IDAT',zlib9),chunk('IEND',Buffer.alloc(0))])
  for(const [key,level] of [['Runtime/epic/eyes/picker.png',6],['Runtime/epic/head-material/albedo.png',5]]){
    const canonicalA=repackArchive(key,pngA)
    const canonicalB=repackArchive(key,pngB)
    assert.deepEqual(canonicalA,canonicalB)
    assert.deepEqual(canonicalA,packPng(pngA,level))
    const len=canonicalA.readUInt32BE(33)
    assert.equal(canonicalA.toString('ascii',37,41),'IDAT')
    assert.equal(canonicalA.readUInt32BE(41+len),crc32(canonicalA.subarray(37,41+len))>>>0)
    assert.deepEqual(inflateSync(canonicalA.subarray(41,41+len)),raw)
    assert.throws(()=>verifiedOutput(key,pngA),SetupError)
  }
  assert.equal(repackArchive('Addons/textiles/denim.png',pngA),undefined)
  assert.equal(packPng(pngA.subarray(0,20),6),undefined)
  assert.equal(packPng(Buffer.concat([pngA,Buffer.from([0])]),6),undefined)
})

test('motion failures distinguish size, raw content and process errors without exposing paths',()=>{
  assert.throws(()=>motionParts(Buffer.alloc(10)),/returned 10 bytes/)
  assert.throws(()=>motionParts(Buffer.alloc(2371387)),/before compression.*SHA-256 [a-f0-9]{64}/)
  const error=pythonFailure('Standing motion',{code:3,stderr:'File "/private/place/convert.py", line 77\nValueError: secret'})
  assert.ok(error instanceof SetupError)
  assert.match(error.message,/Python exit 3, converter line 77/)
  assert.doesNotMatch(error.message,/private|place|secret/)
})
