export { querySupportSql } from "./pg-query-support.js";

export type PgQueryMeta = (table:string)=>{columns:string[];primary:string[]}|undefined;

const quote=(name:string)=>'"'+name.replaceAll('"','""')+'"';
const literal=(value:string)=>"'"+value.replaceAll("'","''")+"'";
const id=(token:string)=>token.startsWith('"') ? token.slice(1,-1).replaceAll('""','"') : token.toLowerCase();
const word=(s?:string)=>s?.toUpperCase() ?? "";
const isId=(s?:string):s is string=>s!==undefined && /^(?:[a-z_][a-z0-9_]*|"(?:[^"]|"")+")$/i.test(s);

/** Lex the bounded dialect used by the API. Comments, quoted text and names
 * are indivisible; a '?' in an evidence string can never become a parameter. */
function tokens(sql:string) {
  const out:string[]=[];
  const re=/\s+|--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|[a-z_][\w$]*|(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?|\?\d*|\$\d+|<=|>=|!=|<>|==|\|\||::|./gi;
  let next=0;
  for(const m of sql.matchAll(re)){
    const t=m[0];
    if(/^\s|^--|^\/\*/.test(t)) continue;
    if(t==="'" || t==='"') throw new SyntaxError("Unclosed SQL literal");
    if(t.startsWith("?")){
      const index=t==="?" ? next+1 : Number(t.slice(1));
      if(!Number.isInteger(index) || index<1 || index>65535) throw new RangeError("Invalid statement parameter");
      out.push("$"+index);
      next=Math.max(next,index);
    } else out.push(t);
  }
  if(out.at(-1)===";")out.pop();
  if(out.includes(";"))throw new SyntaxError("Expected one SQL statement");
  return out;
}

function pragma(t:string[]) {
  const kind=word(t[1]);
  if((kind==="TABLE_INFO" || kind==="FOREIGN_KEY_CHECK") && t[2]==="(" && t[3] && t[4]===")" && t.length===5){
    const name=t[3].startsWith("'") ? t[3] : literal(id(t[3]));
    return "SELECT * FROM __bc_"+kind.toLowerCase()+"("+name+")";
  }
  if(t[2]==="=" && kind==="QUERY_ONLY" && /^(?:ON|OFF|0|1)$/i.test(t[3]??"")){
    return "SET SESSION CHARACTERISTICS AS TRANSACTION READ "+(/^(?:ON|1)$/i.test(t[3]??"")?"ONLY":"WRITE");
  }
  if(t[2]==="=" && ["BUSY_TIMEOUT","JOURNAL_MODE","SYNCHRONOUS","FOREIGN_KEYS","CACHE_SIZE","TEMP_STORE","LEGACY_ALTER_TABLE"].includes(kind))return "";
  if(t.length>2)throw new SyntaxError("Unsupported PostgreSQL compatibility setting: "+kind);
  switch(kind){
    // Regional triggers are persistent here. Every writer increments revisions,
    // so only replacing/truncating the tracking table invalidates the snapshot.
    case "DATA_VERSION":return "SELECT pg_relation_filenode(to_regclass('region_revisions'))::bigint AS data_version";
    case "DATABASE_LIST":return "SELECT 0 AS seq,'main' AS name,'' AS file";
    case "QUERY_ONLY":return "SELECT current_setting('transaction_read_only')::boolean::integer AS query_only";
    case "JOURNAL_MODE":return "SELECT CASE WHEN current_setting('wal_level') IS NOT NULL THEN 'wal' END AS journal_mode";
    case "FOREIGN_KEY_CHECK":return "SELECT * FROM __bc_foreign_key_check()";
    case "FOREIGN_KEYS":return "SELECT (current_setting('session_replication_role') <> 'replica')::integer AS foreign_keys";
    default:throw new SyntaxError("Unsupported PostgreSQL compatibility read: "+kind);
  }
}

/** Balanced argument lists, with nested subqueries and scalar expressions. */
function argumentsOf(t:string[],i:number) {
  let current:string[]=[];
  const args=[current];
  let depth=0;
  for(let j=i+1;j<t.length;j++){
    const v=t[j]??"";
    if(v===")" && depth===0)return {args,end:j};
    if(v==="(")depth++;
    if(v===")")depth--;
    if(v==="," && depth===0){
      current=[];
      args.push(current);
    }else current.push(v);
  }
  throw new SyntaxError("Unclosed SQL expression");
}

function upsert(t:string[],meta:PgQueryMeta){
  if(word(t[0])!=="INSERT")return;
  const mode=word(t[1])==="OR" ? word(t[2]) : "";
  if(mode==="IGNORE" || mode==="REPLACE") t.splice(1,2);
  const table=t[2];
  if(word(t[1])!=="INTO" || !table)return;
  const positional=word(t[3])==="VALUES" || word(t[3])==="SELECT";
  const shape=positional || mode==="REPLACE" ? meta(id(table)) : undefined;
  // ALTER TABLE may append business fields after the synthetic identity.
  if(positional && shape) {
    const fields=shape.columns.filter(c=>!c.startsWith("__bc_"));
    if(!fields.length)throw new TypeError("Missing insert columns: "+table);
    t.splice(3,0,"("+fields.map(quote).join(",")+")");
  }
  if(mode==="IGNORE") t.push("ON CONFLICT DO NOTHING");
  if(mode==="REPLACE"){
    if(!shape?.primary.length)throw new TypeError("Replacement requires the table primary key: "+table);
    const key=shape.primary.map(quote).join(",");
    const columns=shape.columns.filter(c=>!shape.primary.includes(c) && !c.startsWith("__bc_"));
    const assignments=columns.map(c=>quote(c)+"=EXCLUDED."+quote(c));
    assignments.push("__bc_rowid=DEFAULT");
    // EXCLUDED carries server defaults for omitted columns, including a fresh
    // identity. No DELETE/INSERT gap is visible to concurrent transactions.
    t.push("ON CONFLICT ("+key+") DO UPDATE SET "+assignments.join(","));
  }
  const start=t.findIndex((v,i)=>word(v)==="SET" && word(t[i-1])==="UPDATE" && word(t[i-2])==="DO");
  if(start<0)return;
  // SQLite resolves bare RHS references to the current row. PostgreSQL sees
  // both that row and EXCLUDED, and requires explicit qualification.
  const names=new Set((shape ?? meta(id(table)))?.columns);
  let depth=0,lhs=true;
  for(let i=start+1;i<t.length;i++){
    const token=t[i]??"";
    if(token==="(")depth++;
    if(token===")")depth--;
    if(!depth && token===","){lhs=true;continue;}
    if(lhs){names.add(id(token));lhs=false;continue;}
    if(word(token)==="RETURNING")break;
    if(names.has(id(token)) && t[i-1]!=="." && t[i+1]!==".") t[i]=table+"."+token;
  }
}

const rename:Record<string,string>={ROWID:"__bc_rowid",PRAGMA_TABLE_INFO:"__bc_table_info",LIKE:"ILIKE","==":"="};
const catalog="(SELECT seq AS __bc_rowid,kind AS type,name,ddl AS sql,coalesce(tbl_name,name) AS tbl_name FROM __bc_sqlite_schema)";
const functions=new Set(["MAX","MIN","ROUND","JSON_EXTRACT","JSON_REMOVE","JSON_SET","JSON_EACH","BM25","INSTR","JSON_OBJECT","STRFTIME","UNIXEPOCH"]);
function path(s:string) {
  if(!/^'\$(?:\.\w+|\[\d+\])+'$/.test(s))throw new TypeError("Unsupported JSON field path");
  return "ARRAY["+(s.slice(2,-1).match(/\w+/g)??[]).map(literal).join(",")+"]";
}

/** Keep explicitly selected rowid visible to callers. SELECT * still hides
 * the private identity. ORDER BY and predicate references remain expressions. */
function isProjection(t:string[],i:number) {
  const before=t[i-1]==="." ? i-3 : i-1;
  if(!["SELECT",",","DISTINCT"].includes(word(t[before])))return false;
  for(let j=before;j>=0;j--){
    const keyword=word(t[j]);
    if(keyword==="SELECT")return true;
    if(["FROM","WHERE","ORDER","GROUP","("].includes(keyword))return false;
  }
  return false;
}

function expr(t:string[],indexes:Map<string,{alias:string;param:string}>,numericIds:boolean):string{
  const out:string[]=[];
  for(let i=0;i<t.length;i++){
    const v=t[i]??"",k=word(v),next=word(t[i+1]);
    if(functions.has(k) && next==="("){
      const {args,end}=argumentsOf(t,i+1);
      const values=args.map(a=>expr(a,indexes,numericIds));
      const [x="",y="",z=""]=values;
      let sql:string;
      switch(k){
        case "MAX":case "MIN":sql=(values.length===1?k:k==="MAX"?"GREATEST":"LEAST")+"("+values.join(",")+")";break;
        case "ROUND":sql=y?"round(("+x+")::numeric,"+y+")":"round("+x+")";break;
        case "INSTR":sql="strpos("+x+","+y+")";break;
        case "JSON_OBJECT":sql="json_build_object("+values.join(",")+")::text";break;
        case "JSON_EACH":sql=numericIds?"(SELECT value::bigint AS value FROM jsonb_array_elements_text(("+x+")::jsonb))":"jsonb_array_elements_text(("+x+")::jsonb)";break;
        case "JSON_EXTRACT":sql="(("+x+")::jsonb #>> "+path(y)+")";break;
        case "JSON_REMOVE":{
          if(values.length<2)throw new TypeError("Missing JSON removal path");
          const expr=values.slice(1).reduce((v,p)=>"("+v+" #- "+path(p)+")","("+x+")::jsonb");
          sql=expr+"::text";break;
        }
        case "JSON_SET":sql="jsonb_set(("+x+")::jsonb,"+path(y)+",coalesce(to_jsonb(("+z+")::text),'null'::jsonb),true)::text";break;
        case "UNIXEPOCH":
          if(x!=="'subsec'" && x!=="'now'" && x)throw new TypeError("Unsupported Unix timestamp source");
          sql=x==="'subsec'"?"extract(epoch FROM statement_timestamp())":"floor(extract(epoch FROM statement_timestamp()))";
          break;
        case "STRFTIME":
          if(x!=="'%Y-%m-%dT%H:%M:%fZ'")throw new TypeError("Unsupported timestamp pattern");
          sql="to_char(("+(y==="'now'"?"statement_timestamp()":"("+y+")::timestamptz")+(z?" + ("+z+")::interval":"")+") AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')";break;
        case "BM25":{
          const match=indexes.get(id(x));
          if(!match)throw new SyntaxError("Ranking requires a MATCH predicate");
          sql="(-ts_rank("+match.alias+".__bc_fts,__bc_fts_query("+match.param+")))";break;
        }
        default:throw new SyntaxError("Unsupported SQL function");
      }
      out.push(sql);i=end;continue;
    }
    if(next==="MATCH"){
      const match=indexes.get(id(v));
      if(!match)throw new SyntaxError("Unknown search index");
      out.push("("+match.alias+".__bc_fts @@ __bc_fts_query("+match.param+"))");i+=2;continue;
    }
    if(k==="ROWID" && ["FROM",","].includes(next) && isProjection(t,i)) {
      out.push("__bc_rowid AS rowid");continue;
    }
    if(k==="LIMIT" && next==="-" && /^\d+$/.test(t[i+2]??"") && Number(t[i+2])>0) {
      out.push("LIMIT ALL");i+=2;continue;
    }
    if(k==="CROSS" && next==="JOIN")continue;
    if((k==="TEMP"||k==="MAIN") && next==="."){i++;continue;}
    if(k==="INDEXED" && next==="BY"){i+=2;continue;}
    if(k==="IS" && next.startsWith("$")){out.push("IS NOT DISTINCT FROM");continue;}
    if(k==="IS" && next==="NOT" && t[i+2]?.startsWith("$")){out.push("IS DISTINCT FROM");i++;continue;}
    if(v.startsWith("$") && next==="IS"){out.push(v+"::text");continue;}
    if(isId(v) && t[i+1]==="=" && word(t[i+3])==="COLLATE" && word(t[i+4])==="NOCASE"){
      out.push("lower("+v+")=lower("+t[i+2]+")");i+=4;continue;
    }
    if(k==="ELSE" && next==="0" && word(t[i+2])==="END" && t.some(x=>word(x)==="JSON_EXTRACT")){
      out.push("ELSE FALSE");i++;continue;
    }
    const alias=t[i+1];
    if(k==="AS" && alias && /^[a-z]+[A-Z]\w*$/.test(alias)){
      out.push("AS",quote(alias));
      i++;
      continue;
    }
    if(k==="SQLITE_MASTER" || k==="SQLITE_SCHEMA"){out.push(catalog);continue;}
    out.push(k==="INTEGER" && word(t[i-1])==="AS" ? "BIGINT" : rename[k] ?? v);
  }
  return out.join(" ");
}

/** Translate one application-owned SQLite DML statement. Parameter values
 * remain separate and are sent only through the PostgreSQL driver. */
export function translateQuery(sql:string,meta:PgQueryMeta):string {
  const t=tokens(sql);
  if(word(t[0])==="PRAGMA") return pragma(t);
  upsert(t,meta);
  const indexes=new Map<string,{alias:string;param:string}>();
  for(let i=1;i<t.length;i++)if(word(t[i])==="MATCH"){
    const name=id(t[i-1]??"");
    const from=t.findIndex((v,j)=>id(v)===name && word(t[j-1])==="FROM");
    const table=t[from], param=t[i+1];
    if(!table || !param)throw new SyntaxError("Missing full text search relation");
    const alias=t[from+(word(t[from+1])==="AS"?2:1)];
    indexes.set(name,{alias:isId(alias) && !["WHERE","JOIN","CROSS"].includes(word(alias)) ? alias : table,param});
  }
  return expr(t,indexes,/\bseq\s*=\s*ids\.value\b/i.test(sql));
}
