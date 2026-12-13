# BotRank 在 PostgreSQL 上的向量召回

## 部署与迁移

应用继续支持原生 SQLite。选用 PostgreSQL 时，管理员可在目标数据库安装 [pgvector](https://github.com/pgvector/pgvector) 0.8 或以上版本。按数据库主版本选用发行版软件包，例如 Debian 的 `postgresql-17-pgvector`。以下命令由管理员在指定数据库执行一次。应用角色无需安装扩展的权限，`public` 应禁止非受信用户建对象。

```sql
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
SELECT extversion, extnamespace::regnamespace FROM pg_extension WHERE extname='vector';
```

- `services/api/src/storage/pg-vector.ts` 在初始化索引时检测 `public.vector` 和 HNSW。缺少扩展或 HNSW 时 PostgreSQL 仍使用相同的倒排、向量主轴及最近记录召回，读取便携向量在进程内计算余弦。外部提供的其他维度保留此路径。全零向量仅参与词项和最近记录召回。
- `botrank_catalog.embedding` 始终保存 Float32 字节。启用扩展后，256 维向量同步写入当前应用 schema 的 `botrank_vectors`，通过外键级联删除，使用余弦 HNSW 索引。此表可由目录重建，回迁 SQLite 时排除它。
- 已有库首次启用扩展应暂停写入，在维护窗口安装，运行 `rebuildPgVectors(db)` 并重启所有工作进程。首次检测到缺少派生表也会自动建表回填。函数每页读取 256 条，只填补缺失行，重复执行不重复计数。迁移后检查下方结果为 0。大型已有库须预留构建索引的时间和额外磁盘，评估数据库的语句超时和锁等待限制。
- 回退可用已核验的 SQLite 导出，或在未安装扩展的新 PostgreSQL 库恢复便携数据。不要在运行中的数据库直接删除扩展。扩展状态由每个索引实例在初始化时确定。

```sql
SELECT count(*) AS missing
FROM botrank_catalog c LEFT JOIN botrank_vectors v ON c.seq=v.doc
WHERE octet_length(c.embedding)=1024 AND v.doc IS NULL;
```

## 查询与授权

`BotRankIndex.putMany` 在同一保存点内按至多 128 个文档一批写主表、倒排与向量表。内容未变化时保留原序号。导入任务可用 `await index.putBatches(documents, 500)` 每 500 条独立提交并让出事件循环。失败时可重新提交相同数据。

`BotRankIndex.search` 在一个 SQL 快照中合并词项、双语概念、主轴、最近记录和原生余弦近邻。全通道限定圈层、行业、互补角色、非本人、未过期。原生距离限定相同模型和向量维度。候选先合并去重，再用词项权重 55% 与余弦 45% 组合，分数相同时按 ID 排序。PostgreSQL 路径不缓存跨会话结果。小表或过滤选择性高时数据库可选择精确排序。HNSW 近似检索存在遗漏可能，尤其是授权子集很小或大量同分向量时。pgvector 0.8 及以上启用迭代扫描以补足过滤后的结果。查询所在事务禁用 JIT，避免小批查询的编译开销。

`botrank/recommend.ts` 在同一业务事务内按 ID 批量读取当前有效意图，复核圈成员、禁言、拉黑、组织与代理授权。双方硬条件验证通过或缺信息后才批量读取排序信号，曝光仅记录最终页面。缺失的条件继续标记为待确认。向量相似度本身不证明资格，候选索引只接收准许在对应范围公开的摘要与字段。一个页面的匹配记录、问题和曝光按表批量写入。

## 副本启动与维护开销

全平台迁移和累计至少 512 条的 `putBatches` 后台导入在完成时运行 `analyzeRankImport`，只更新当前 schema 中已存在的目录、词项、向量、意图和用户表统计。单次发布不运行 `ANALYZE`。其他方式批量写入后应由维护任务补做，避免自动统计尚未完成时出现慢查询。

- 正常启动仅查询 PostgreSQL 元数据，检查基础表、索引、触发器及扩展状态。已完成迁移的副本不会因注册新连接重复改写目录触发器、回填或读取全表。首次建表和安装向量派生表通过按 schema 的事务级咨询锁串行化，取得锁后重新判断，避免抢建。安装事务失败时整体撤销。
- 在已有数据上首次启用向量或显式修复缺行需要顺序检查目录。按递增主键分页，逐页对接向量表主键，避免反连接反复构建全表哈希。默认修复限于补缺，已有错误向量不会被它改写。缺失的 HNSW 索引会重建，已有但无效的索引会报错，管理员应先检查异常原因再维护索引。
- 按以下命令跑集成验证，数据库为专用测试库。测试创建随机 schema 并仅删除自己创建的 schema。没有数据库地址时仅运行 SQLite 测试。未启用扩展时跳过两项仅针对原生索引的验证。

```sh
pnpm exec vitest run tests/pg-vector-retrieval.test.ts
```

测试含独立读写连接、跨实例撤回即时可见、520 条多页回填、派生表恢复、非默认维度回退、错误批次回滚、范围隔离、超价过滤、用户隐藏反馈。在两个相同的服务请求中分别提供 1 个和 8 个符合条件的供方，对数据库的调用次数增量不超过 2 次。实测启用扩展的普通应用角色通过 5 项，另起未安装扩展的 PostgreSQL 集群通过 3 项，跳过 2 项原生索引验证。

## 本地合成基准

原始观测见 [postgres-vector.jsonl](../qa/postgres-vector.jsonl)。Linux 容器配额 4 个 CPU 核、32 GiB 内存，Node.js 24.22.3，PostgreSQL 17.12，pgvector 0.8.0，Unix 套接字。使用 Debian 签名软件源的 `postgresql-17-pgvector_0.8.0-1_amd64.deb`。同一机器有其他测试负载。每个规模使用独立 schema 和进程，对新索引顺序写入 500 条一批，执行 `ANALYZE`，随后在单连接执行 100 个不同的英语需求查询，每次取 20 个中文供给。数据生成、SKU 与查询顺序同 [SQLite 合成检索基准](../qa/botrank-bench-hybrid.mjs)。PG 不包含断开重连或重复请求缓存测试。表中数字测量索引层，不含 HTTP、整页排序、授权复核或多用户并发。

|供给数|构建秒|P50 ms|P95 ms|P99 ms|查询/秒|单次新增到可检索 ms|Node 单核 CPU|Node 峰值 RSS MiB|PG 表和索引 MiB|
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
|1,000|0.70|5.40|10.49|12.31|156.76|8.50|33.39%|88.51|6.69|
|10,000|6.03|4.26|8.76|13.54|198.55|10.50|36.26%|142.07|54.86|
|100,000|103.92|9.43|38.63|64.84|67.26|29.93|12.07%|253.24|581.91|

CPU 与 RSS 只计 Node 进程。磁盘为当前 schema 的 BotRank 表与索引总尺寸，排除 WAL。新增可见时间仅测一次插入并立即查询，断言返回新增文档。三组的第一条同 SKU 均为 100/100。以每次最多 20 个同 SKU 供给计，命中分别为 100/100、1,000/1,000、2,000/2,000。检索不调用外部模型，Token 用量为零。数据未测量真实合作成功率或每笔成功交易成本。

1 万条上检查 `EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)`，热查询命中 HNSW、倒排主键和目录主键。诊断时曾观察到 84 个 JIT 编译函数，关闭当前事务的 JIT 后该查询的单次 PG 执行从 43.64 ms 到 2.29 ms。不同统计信息、查询分布和过滤选择性可改变执行计划。大批量导入后建议更新统计信息并检查本机的执行计划。初测后对副本启动和缺行修复路径另作元数据与分页优化，表中数据保留原始测量值。

## 复现

先在仓库根目录构建 API，将 `BOTCAMP_TEST_POSTGRES_URL` 设为允许独占创建新 schema 的专用测试数据库，并确认该库启用了 `public.vector`。脚本只清理其成功独占创建的随机 schema。

```sh
pnpm --filter @botcamp/api... build
for n in 1000 10000 100000
do
  node --input-type=module - "$n" <<'JS'
import {randomUUID} from "node:crypto";
import {performance} from "node:perf_hooks";
import {strict as assert} from "node:assert";
import {openPostgres, pgNative} from "./services/api/dist/storage/postgres.js";
import {BotRankIndex} from "./services/api/dist/botrank/retrieval.js";
const url=process.env.BOTCAMP_TEST_POSTGRES_URL;
assert(url);
const size=Number(process.argv[2]);
const schema="br_bench_"+randomUUID().replaceAll("-","");
const db=openPostgres({url,schema,createSchema:"exclusive"});
function doc(i,role){
  const id=role+i, sku=i%1000;
  const text=role==="demand" ? "Need insulated flasks, SKU"+sku+" custom packaging" :
    "保温杯 SKU"+sku+" 供应，可定制包装";
  return {id,ownerId:id,role,domain:"trade",scope:"rank:synthetic",text,expiresAt:4102444800000};
}
function* offers(){for(let i=0;i<size;i++)yield doc(i,"supply");}
try{
  const t=performance.now();
  const index=new BotRankIndex(db);
  await index.putBatches(offers(),500);
  const buildMs=performance.now()-t;
  for(const table of ["botrank_catalog","botrank_vectors","botrank_postings"])
    pgNative(db,"ANALYZE "+table);
  const rows=pgNative(db,"SELECT count(*) n FROM botrank_vectors").rows[0].n;
  assert.equal(rows,size);
  const space=pgNative(db,"SELECT sum(pg_total_relation_size(oid)) bytes FROM pg_class WHERE relnamespace=current_schema()::regnamespace AND relkind='r' AND relname LIKE 'botrank_%'").rows[0];
  const times=[];let top1=0, sameSku=0;
  const cpu=process.cpuUsage(),start=performance.now();
  for(let i=0;i<100;i++){
    const q=doc(i*53,"demand"),now=performance.now();
    const result=index.search(q,20);
    times.push(performance.now()-now);
    const same=r=>Number(r.id.slice(6))%1000===(i*53)%1000;
    if(result[0]&&same(result[0]))top1++;
    sameSku+=result.filter(same).length;
  }
  const elapsed=performance.now()-start,used=process.cpuUsage(cpu);
  times.sort((a,b)=>a-b);
  const insert=performance.now();
  index.put(doc(size,"supply"));
  const read=index.search(doc(0,"demand"),20);
  const updated=performance.now()-insert;
  assert(read.some(r=>r.id==="supply"+size));
  console.log(JSON.stringify({size,buildMs,p50:times[49],p95:times[94],p99:times[98],
    queriesPerSecond:100000/elapsed,top1,sameSku,updateMs:updated,
    nodeCpuPercent:(used.user+used.system)/(10*elapsed),
    nodePeakMiB:process.resourceUsage().maxRSS/1024,fileMiB:space.bytes/2**20}));
}finally{
  if(db.isTransaction) db.exec("ROLLBACK");
  pgNative(db,'DROP SCHEMA "'+schema+'" CASCADE');
  db.close();
}
JS
done
```
