// Match the original zlib wire format even on hosts with a different deflater.
// This module is bundled into Companion, never loaded from the package cache.
import {deflate,gzip} from 'pako'
import {crc32,gunzipSync,inflateSync} from 'node:zlib'

const pngSignature=Buffer.from([137,80,78,71,13,10,26,10])

export function packArchive(raw,level){
  const bytes=Buffer.from(gzip(raw,{level}))
  bytes[9]=19 // Producer byte in the original release.
  return bytes
}

function pngChunk(type,data){
  const out=Buffer.alloc(12+data.length)
  out.writeUInt32BE(data.length,0)
  out.write(type,4,4,'ascii')
  data.copy(out,8)
  out.writeUInt32BE(crc32(out.subarray(4,8+data.length))>>>0,8+data.length)
  return out
}

// Re-deflate PNG IDAT streams with the bundled encoder so hosts whose system
// libz uses zlib-ng (e.g. Fedora) produce identical verified PNG bytes.
export function packPng(data,level){
  if(data.length<33||!data.subarray(0,8).equals(pngSignature))return
  let offset=8,width=0,seenIdat=false,ended=false
  const before=[],idats=[],after=[]
  while(offset+12<=data.length){
    const length=data.readUInt32BE(offset)
    const next=offset+12+length
    if(next>data.length||ended)return
    const type=data.toString('ascii',offset+4,offset+8)
    const payload=data.subarray(offset+8,offset+8+length)
    const full=data.subarray(offset,next)
    if(type==='IHDR'){
      if(length!==13||width||seenIdat)return
      width=payload.readUInt32BE(0)
      if(!width)return
      before.push(full)
    }else if(type==='IDAT'){
      if(!width||after.length)return
      seenIdat=true
      idats.push(payload)
    }else{
      if(type==='IEND'){
        if(length!==0)return
        ended=true
      }
      ;(seenIdat?after:before).push(full)
    }
    offset=next
  }
  if(!width||!idats.length||!ended||offset!==data.length)return
  const raw=inflateSync(Buffer.concat(idats),{maxOutputLength:48*1024*1024})
  const zipped=Buffer.from(deflate(raw,{level}))
  const block=Math.max(65536,width*4)
  const parts=[pngSignature,...before]
  for(let i=0;i<zipped.length;i+=block)parts.push(pngChunk('IDAT',zipped.subarray(i,i+block)))
  parts.push(...after)
  return Buffer.concat(parts)
}

// Only for newly generated files. The caller still checks the full result
// against the original byte count and SHA-256 before it can be installed.
export function repackArchive(key,data){
  if(key.endsWith('.png')){
    if(key.startsWith('Runtime/epic/eyes/'))return packPng(data,6)
    if(key.startsWith('Runtime/epic/head-material/'))return packPng(data,5)
    return
  }
  const repack=(bytes,level)=>packArchive(gunzipSync(bytes,{maxOutputLength:48*1024*1024}),level)
  if(key==='Tables/posing/solver-data.js'){
    const text=data.toString('utf8')
    const marker='\nexport const packed="'
    const start=text.lastIndexOf(marker)
    if(start<0||!text.endsWith('"\n'))return
    const prefix=text.slice(0,start+marker.length)
    const packed=repack(Buffer.from(text.slice(prefix.length,-2),'base64'),9)
    return Buffer.from(prefix+packed.toString('base64')+'"\n')
  }
  if(data[0]!==31||data[1]!==139)return
  if(key.startsWith('Runtime/epic/eyes/'))return repack(data,4)
  if(key.startsWith('Runtime/epic/makeup/'))return repack(data,6)
  const level={
    'Runtime/posing/skin-v1.bin':6,
    'Runtime/head/conform-v1.bin':2,
    'Runtime/head/dental-model.bin':5,
    'Runtime/presets/regions-v1.bin':6,
    'Runtime/dna/assembly-v1.bin':7,
    'Runtime/dna/face-v1.bin':7,
    'Runtime/epic/state-lods.bin':7
  }[key]
  if(level)return repack(data,level)
}
