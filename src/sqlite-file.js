import initSQLite from '@sqlite.org/sqlite-wasm';

// SQLite calls xRead synchronously in the dedicated data worker. Keep offsets
// as safe JS integers, including beyond 4 GiB. Never map the file into WASM.
const blockSize=256*1024, maxBlocks=64;
function bufferedReader(file,read) {
  const blocks=new Map();
  return (offset,out)=>{
    let done=0;
    while(done<out.length&&offset<file.size){
      const start=Math.floor(offset/blockSize)*blockSize;
      let block=blocks.get(start);
      if(block)blocks.delete(start);
      else {
        const end=Math.min(start+blockSize,file.size);
        block=new Uint8Array(read(file.slice(start,end)));
        if(block.length!==end-start)throw Error('Unvollständiger Dateizugriff.');
        if(blocks.size>=maxBlocks)blocks.delete(blocks.keys().next().value);
      }
      blocks.set(start,block);
      const pos=offset-start,n=Math.min(block.length-pos,out.length-done);
      out.set(block.subarray(pos,pos+n),done);
      offset+=n;done+=n;
    }
    out.fill(0,done);
    return done===out.length;
  };
}

let ready;
function install(sqlite){
  const {capi:c,wasm}=sqlite,files=new Map(),handles=new Map();
  const io=new c.sqlite3_io_methods(),vfs=new c.sqlite3_vfs();
  const name='snapshot',base=new c.sqlite3_vfs(c.sqlite3_vfs_find(null));
  io.$iVersion=vfs.$iVersion=1;
  vfs.$szOsFile=c.sqlite3_file.structInfo.sizeof;
  vfs.$mxPathname=128;
  vfs.$zName=wasm.allocCString(name);
  for(const key of ['$xRandomness','$xSleep','$xCurrentTime'])vfs[key]=base[key];
  base.dispose();
  sqlite.vfs.installVfs({
    io:{struct:io,methods:{
      xClose(p){handles.delete(p);return 0;},
      xRead(p,dest,n,offset){
        try{
          const pos=Number(offset);
          if(!Number.isSafeInteger(pos)||pos<0)return c.SQLITE_IOERR_READ;
          const out=wasm.heap8u().subarray(dest,dest+n);
          return handles.get(p).read(pos,out)?0:c.SQLITE_IOERR_SHORT_READ;
        }catch{return c.SQLITE_IOERR_READ;}
      },
      xFileSize(p,out){wasm.poke64(out,BigInt(handles.get(p).size));return 0;},
      xWrite:()=>c.SQLITE_READONLY,xTruncate:()=>c.SQLITE_READONLY,
      xSync:()=>0,xLock:()=>0,xUnlock:()=>0,
      xCheckReservedLock(p,out){wasm.poke32(out,0);return 0;},
      xFileControl:()=>c.SQLITE_NOTFOUND,xSectorSize:()=>4096,
      xDeviceCharacteristics:()=>c.SQLITE_IOCAP_IMMUTABLE
    }},
    vfs:{struct:vfs,methods:{
      xOpen(p,z,file,flags,out){
        const entry=z&&files.get(wasm.cstrToJs(z));
        if(!entry||!(flags&c.SQLITE_OPEN_READONLY))return c.SQLITE_CANTOPEN;
        const f=new c.sqlite3_file(file);
        f.$pMethods=io.pointer;f.dispose();
        handles.set(file,entry);
        if(out)wasm.poke32(out,c.SQLITE_OPEN_READONLY);
        return 0;
      },
      xAccess(p,z,flags,out){wasm.poke32(out,files.has(wasm.cstrToJs(z))?1:0);return 0;},
      xFullPathname(p,z,n,out){return wasm.cstrncpy(out,z,n)<n?0:c.SQLITE_CANTOPEN;},
      xDelete:()=>c.SQLITE_READONLY
    }}
  });
  let serial=0;
  return (file,read)=>{
    const path='/snapshot-'+(++serial);
    files.set(path,{size:file.size,read:bufferedReader(file,read)});
    try{return new sqlite.oo1.DB(path,'r',name);}
    finally{files.delete(path);}
  };
}

export async function openFile(file,read){
  if(!read){
    const reader=new FileReaderSync();
    read=blob=>reader.readAsArrayBuffer(blob);
  }
  ready??=initSQLite().then(install);
  return (await ready)(file,read);
}
