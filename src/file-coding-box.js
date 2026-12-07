import {openFile} from './sqlite-file.js';
import {codingResponse} from './coding-box-database.js';
import {exactTime} from './timestamps.js';

export async function openCodingFile(file,read){
  const db=await openFile(file,read);
  try{return new FileCodingBox(db);}
  catch(error){db.close();throw error;}
}

// Only index identifying metadata in temporary memory. Responses, logs and
// unrelated tables stay in the source file. CROSS JOIN keeps the large table
// on the outside of each scan, even for exports without any indexes.
class FileCodingBox {
  direct=true;
  constructor(db){
    this.db=db;
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-8192');
    this.tables=new Set(db.selectValues("SELECT name FROM main.sqlite_schema WHERE type='table'"));
    if(!['workspace','persons','bookletinfo','booklet','unit','response'].every(t=>this.tables.has(t)))
      throw Error('Die Direktansicht unterstützt nur SQLite-Sicherungen der Coding-Box.');
    const workspaces=db.selectObjects('SELECT id,name FROM main.workspace LIMIT 2');
    if(workspaces.length!==1)throw Error('Eine Sicherung genau eines Coding-Box-Arbeitsbereichs verwenden.');
    this.fields=new Set(db.selectValues("SELECT name FROM pragma_table_info('response')"));
    db.createFunction('fold',(_ctx,s)=>String(s).toLowerCase());
    db.exec(`
      CREATE TEMP TABLE readers(id INTEGER PRIMARY KEY,grp,login,code,needle);
      INSERT INTO readers SELECT id,"group",login,coalesce(code,''),
        fold("group"||' '||login||' '||coalesce(code,'')) FROM main.persons;
      CREATE TEMP TABLE titles(id INTEGER PRIMARY KEY,name);
      INSERT INTO titles SELECT id,name FROM main.bookletinfo;
      CREATE TEMP TABLE books(id INTEGER PRIMARY KEY,person,title);
      INSERT INTO books SELECT b.id,b.personid,t.name FROM main.booklet b
        LEFT JOIN temp.titles t ON t.id=b.infoid;
      CREATE TEMP TABLE tasks(id INTEGER PRIMARY KEY,book,name,needle);
      INSERT INTO tasks SELECT id,bookletid,name,fold(name||' '||coalesce(nullif(alias,''),name)) FROM main.unit;
      PRAGMA query_only=ON;`);
    const count=t=>db.selectValue('SELECT count(*) FROM main.'+t);
    this.info={format:'coding-box',direct:true,version:'v3',workspace:workspaces[0].id,
      workspace_name:workspaces[0].name,people:count('persons'),booklets:count('booklet'),
      units:count('unit'),responses:count('response'),native_tables:this.tables.size,
      groups:db.selectObjects('SELECT grp AS "group",count(*) people FROM temp.readers GROUP BY grp')};
  }
  close(){this.db.close();}
  summary(){return this.info;}
  setVersion(version){
    if(!['v1','v2','v3'].includes(version))throw Error('Kodierversion v1, v2 oder v3 angeben.');
    this.info.version=version;
    return this.summary();
  }
  check(){
    const integrity=this.db.selectObjects('PRAGMA main.integrity_check');
    return {ok:integrity.length===1&&integrity[0].integrity_check==='ok',integrity,foreignKeys:[],duplicates:[],units:[]};
  }
  page({mode='responses',search='',unit='',group='',page=0,pageSize=100}){
    page=Math.max(0,Math.floor(Number(page)||0));
    pageSize=Math.max(1,Math.min(100,Math.floor(Number(pageSize)||100)));
    const logs=mode==='logs',version=this.info.version;
    const filters=[],params=[];
    if(group){filters.push('p.grp=?');params.push(group);}
    if(search){filters.push('instr(p.needle,?)');params.push(search.toLowerCase());}
    if(unit){filters.push('instr(u.needle,?)');params.push(unit.toLowerCase());}
    const sources=logs?['bookletlog','unitlog'].filter(t=>this.tables.has(t)&&!(unit&&t==='bookletlog')):['response'];
    const queries=sources.map(table=>{
      const book=table==='bookletlog';
      const join=book?'':' CROSS JOIN temp.tasks u ON u.id=r.unitid';
      const from=' FROM main.'+table+' r'+join+' CROSS JOIN temp.books b ON b.id='+(book?'r.bookletid':'u.book')+
        ' CROSS JOIN temp.readers p ON p.id=b.person'+(filters.length?' WHERE '+filters.join(' AND '):'');
      const base='p.grp AS "group",p.login,p.code AS personCode,b.title AS booklet,'+(book?"''":'u.name')+' AS unit';
      const columns=logs?(book?"'Testheft'":"'Aufgabe'")+" AS scope,r.ts,r.key,coalesce(r.parameter,'') AS parameter":
        ['variableid','value','subform','status','status_'+version,'code_'+version,'score_'+version]
          .map(key=>this.fields.has(key)?'r.'+key:'NULL AS '+key).join(',');
      return {from,select:'SELECT '+base+','+columns+from+' ORDER BY r.rowid'};
    });
    const key=JSON.stringify([mode,group,search,unit]);
    if(this.last?.key!==key){
      const counts=queries.map(({from})=>this.db.selectValue('SELECT count(*)'+from,params.length?params:undefined));
      if(!logs&&!filters.length&&counts[0]!==this.info.responses)throw Error('Antwort ohne zugehörige Aufgabe oder Testperson.');
      this.last={key,counts};
    }
    const {counts}=this.last,rows=[];
    let offset=page*pageSize;
    for(const [i,{select}] of queries.entries()){
      if(offset>=counts[i]){offset-=counts[i];continue;}
      for(const r of this.db.selectObjects(select+' LIMIT ? OFFSET ?',[...params,pageSize-rows.length,offset])){
        if(logs)rows.push({...r,ts:exactTime(r.ts)});
        else {
          const {id,...answer}=codingResponse(r,version);
          const {group,login,personCode,booklet,unit,subform}=r;
          rows.push({group,login,personCode,booklet,unit,subform:subform||'',variable:id,...answer});
        }
      }
      offset=0;
      if(rows.length===pageSize)break;
    }
    return {mode,total:counts.reduce((a,b)=>a+b,0),page,pageSize,rows};
  }
}
