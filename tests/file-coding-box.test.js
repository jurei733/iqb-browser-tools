import test from 'node:test';
import assert from 'node:assert/strict';
import initSqlJs from 'sql.js';
import {native} from './native-snapshot.js';
import {openCodingFile} from '../src/file-coding-box.js';
import {OutputDatabase} from '../src/database.js';
import {databasePage} from '../src/database-view.js';

const SQL=await initSqlJs();
const open=bytes=>openCodingFile({size:bytes.length,slice:(a,b)=>bytes.slice(a,b)},chunk=>chunk);

test('direct inspection matches the working copy across versions, filters, Int64 and log pages',async()=>{
  const source=new SQL.Database(native());
  source.run(`
    UPDATE persons SET "group"='Ü_100%';
    UPDATE response SET code_v3=9007199254740993,value=NULL WHERE id=50;
    UPDATE response SET value='',subform='Teil',status_v2=NULL WHERE id=52;
    CREATE TABLE bookletlog(bookletid,key,parameter,ts);
    INSERT INTO bookletlog VALUES(30,'start',NULL,-9223372036854775808);
    CREATE TABLE unitlog(unitid,key,parameter,ts);
    INSERT INTO unitlog VALUES(40,'end','ok',9223372036854775807);`);
  const bytes=source.export();source.close();
  const direct=await open(bytes),copy=new OutputDatabase(SQL,bytes);
  try{
    assert.equal(direct.check().ok,true);
    for(const version of ['v1','v2','v3']){
      direct.setVersion(version);copy.setVersion(version);
      for(const options of [{},{search:'ü_100%',unit:'ALIAS'},{search:'%'},{search:"' OR 1"},
        {pageSize:1,page:1},{pageSize:500},{group:'other'},{mode:'logs'},
        {mode:'logs',pageSize:1,page:1},{mode:'logs',unit:'alias'}]){
        assert.deepEqual(direct.page(options),databasePage(copy.people(options.group??null),options));
      }
    }
    assert.throws(()=>direct.setVersion('invalid'));
  }finally{direct.close();copy.close();}
});

test('failed opens leave a previous snapshot readable, optional logs may be absent',async()=>{
  const previous=await open(native()),source=new SQL.Database(native());
  try{
    source.run('INSERT INTO workspace VALUES(8,1,NULL)');
    await assert.rejects(open(source.export()),/genau eines/);
    assert.equal(previous.page({}).total,3);
    assert.equal(previous.page({mode:'logs'}).total,0);
    await assert.rejects(open(new Uint8Array(4096)),/Coding-Box|database/);
  }finally{previous.close();source.close();}
});
