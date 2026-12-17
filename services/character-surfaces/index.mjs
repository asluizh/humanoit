// Node-only surface adapter. Companion selects the sources, staging paths and
// interpreter. No paths, commands or texture metadata come from a project.
import {createHash} from 'node:crypto'
import {lstat,mkdtemp,open,readFile,rm,unlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename,isAbsolute,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {stageDecoder,runCharacterPython} from '../character-grooms/decoder.mjs'
import {verifiedOutput} from '../character-tools/results.mjs'
import pins from '../character-pins.json' with {type:'json'}
import recipe from './recipe.json' with {type:'json'}

const script=fileURLToPath(new URL('convert.py',import.meta.url))
async function withDecoder(signal,work){
  signal?.throwIfAborted()
  const cwd=await mkdtemp(join(tmpdir(),'humanoit-surfaces-'))
  try{
    await stageDecoder(cwd)
    signal?.throwIfAborted()
    return await work(cwd)
  }finally{await rm(cwd,{recursive:true,force:true,maxRetries:3})}
}

export async function checkSurfaces({signal}={}){
  try{
    await withDecoder(signal,cwd=>runCharacterPython(script,['--check'],{cwd,signal}))
    return {available:true}
  }catch(error){
    signal?.throwIfAborted()
    return {available:false,reason:error.message.startsWith('Set HUMANOIT_')?error.message:
      'Materials require the licensed Oodle decoder and Python with NumPy, SciPy and WebP-enabled Pillow.'}
  }
}

async function conversionInputs(sources,signal){
  const inputs={}
  for(const path of recipe.inputs){
    signal?.throwIfAborted()
    const key=basename(path),pin=pins.inputs[key],source=sources[key]
    if(!pin?.sha256||pin.path!==path||!source||!isAbsolute(source))
      throw Error('Missing surface input · '+key)
    const info=await lstat(source).catch(()=>null)
    if(!info?.isFile()||info.size!==pin.bytes)throw Error('Invalid surface input · '+key)
    // The worker checks the digest of the exact bytes it will decode.
    inputs[key]={path:source,bytes:pin.bytes,sha256:pin.sha256}
  }
  return inputs
}

export async function convertSurfaces({sources,outputs,signal,progress=()=>{}}){
  signal?.throwIfAborted()
  const paths=recipe.outputs.map(key=>outputs[key])
  if(paths.some(path=>!path||!isAbsolute(path))||new Set(paths).size!==paths.length)
    throw Error('Expected a distinct staging path for each surface.')
  const inputs=await conversionInputs(sources,signal)
  await withDecoder(signal,async cwd=>{
    progress('Preparing eye textures, makeup masks, lashes and dental materials')
    const input=JSON.stringify({inputs,outputs:recipe.outputs})
    await runCharacterPython(script,[],{cwd,signal,input})
    signal?.throwIfAborted()
    progress('Verifying surface files and texture metadata')
    // Check the entire batch before publishing any output. Never overwrite
    // an existing file, even if the staging path changed during conversion.
    const buffers=[]
    const headPrefix='Runtime/epic/head-material/'
    const headFiles=new Map()
    for(const [i,key] of recipe.outputs.entries()){
      let data=await readFile(join(cwd,String(i)),{signal})
      if(key==='Tables/portrait/head-textures.json'){
        const inventory=JSON.parse(data.toString('utf8'))
        for(const [name,entry] of Object.entries(inventory)){
          const png=headFiles.get(name)
          if(png){
            entry.bytes=png.length
            entry.sha256=createHash('sha256').update(png).digest('hex')
          }
        }
        data=Buffer.from(JSON.stringify(inventory,null,2)+'\n')
      }
      const verified=verifiedOutput(key,data)
      if(key.startsWith(headPrefix)&&key.endsWith('.png'))
        headFiles.set(key.slice(headPrefix.length,-4),verified)
      buffers.push(verified)
    }
    const created=[]
    try{
      for(const [i,path] of paths.entries()){
        signal?.throwIfAborted()
        const file=await open(path,'wx',0o600)
        created.push(path)
        try{await file.writeFile(buffers[i],{signal})}finally{await file.close()}
      }
      signal?.throwIfAborted()
    }catch(error){
      await Promise.allSettled(created.map(path=>unlink(path)))
      throw error
    }
  })
}
