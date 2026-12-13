// All helpers belong to the configured search_path, and run as the invoking role.
// No public objects, extensions or database-level settings. Dynamic identifiers
// for integrity checks come from this schema’s catalog and are quoted as names.
export const querySupportSql = String.raw`
CREATE OR REPLACE FUNCTION unicode_lower(t text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $bc$
  SELECT lower(normalize(t,NFKC));
$bc$;

CREATE OR REPLACE FUNCTION __a2a_before_deadline(t text) RETURNS integer
LANGUAGE sql VOLATILE AS $bc$
  SELECT CASE WHEN pg_input_is_valid(t, 'timestamptz')
    THEN (isfinite(t::timestamptz) AND t::timestamptz > clock_timestamp())::int ELSE 0 END;
$bc$;

CREATE OR REPLACE FUNCTION __bc_fts_query(q text) RETURNS tsquery
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $bc$
DECLARE
  part text[];
  expr text := '';
  field_weight text := '';
BEGIN
  -- BotCamp emits quoted tokens, optional prefixes, parentheses, AND and OR.
  -- Build a tsquery value, never an SQL expression.
  FOR part IN SELECT regexp_matches(q,
    '"([^"]+)"(\*?)|(AND|OR|\(|\))|(thread_id|\{body_tok attachment_tok\})\s*:', 'g') LOOP
    IF part[4] IS NOT NULL THEN
      field_weight := CASE part[4] WHEN 'thread_id' THEN 'A' ELSE 'D' END;
      CONTINUE;
    END IF;
    expr := expr || CASE part[3]
      WHEN 'AND' THEN ' & ' WHEN 'OR' THEN ' | ' WHEN '(' THEN '(' WHEN ')' THEN ')'
      ELSE quote_literal(lower(part[1])) ||
        CASE WHEN part[2]='*' OR field_weight<>'' THEN ':'||part[2]||field_weight ELSE '' END END;
  END LOOP;
  IF expr='' THEN RETURN plainto_tsquery('simple',q); END IF;
  RETURN expr::tsquery;
EXCEPTION WHEN syntax_error OR invalid_text_representation THEN
  RETURN plainto_tsquery('simple',q);
END;
$bc$;

CREATE OR REPLACE FUNCTION __bc_table_info(tab text)
RETURNS TABLE(cid integer, name text, type text, "notnull" integer, dflt_value text, pk integer)
LANGUAGE sql STABLE AS $bc$
  SELECT (row_number() OVER(ORDER BY a.attnum)-1)::integer, a.attname::text,
    CASE a.atttypid WHEN 'bigint'::regtype THEN 'INTEGER' WHEN 'bytea'::regtype THEN 'BLOB'
      WHEN 'double precision'::regtype THEN 'REAL' ELSE upper(format_type(a.atttypid,a.atttypmod)) END,
    a.attnotnull::int, pg_get_expr(d.adbin,d.adrelid), coalesce(array_position(k.conkey,a.attnum),0)
  FROM pg_catalog.pg_class t JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
  JOIN pg_catalog.pg_attribute a ON a.attrelid=t.oid AND a.attnum>0 AND NOT a.attisdropped
  LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=t.oid AND d.adnum=a.attnum
  LEFT JOIN pg_catalog.pg_constraint k ON k.conrelid=t.oid AND k.contype='p'
  WHERE n.nspname=current_schema() AND t.relname=tab
    AND a.attname NOT IN ('__bc_rowid','__bc_fts')
  ORDER BY a.attnum;
$bc$;

-- A validated FK may still have pending violations inside a deferred write.
-- Check actual rows, including composite keys. Do not reveal foreign tenants.
CREATE OR REPLACE FUNCTION __bc_foreign_key_check(tab text DEFAULT NULL)
RETURNS TABLE("table" text, "rowid" bigint, parent text, fkid integer)
LANGUAGE plpgsql STABLE AS $bc$
DECLARE
  link record;
BEGIN
  FOR link IN
    SELECT n.nspname AS scope, c.relname AS child, p.relname AS target,
      CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
        WHERE a.attrelid=c.oid AND a.attname='__bc_rowid' AND NOT a.attisdropped)
        THEN 'r.__bc_rowid' ELSE 'NULL::bigint' END AS identity_expr,
      (row_number() OVER (PARTITION BY c.oid ORDER BY k.oid DESC)-1)::int AS ordinal,
      string_agg(format('r.%I IS NOT NULL',a.attname),' AND ' ORDER BY cols.pos) AS present,
      string_agg(format('p.%I=r.%I',b.attname,a.attname),' AND ' ORDER BY cols.pos) AS matches
    FROM pg_catalog.pg_constraint k
    JOIN pg_catalog.pg_class c ON c.oid=k.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_catalog.pg_class p ON p.oid=k.confrelid AND p.relnamespace=c.relnamespace
    CROSS JOIN LATERAL unnest(k.conkey,k.confkey) WITH ORDINALITY AS cols(src,dst,pos)
    JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attnum=cols.src
    JOIN pg_catalog.pg_attribute b ON b.attrelid=p.oid AND b.attnum=cols.dst
    WHERE k.contype='f' AND n.nspname=current_schema() AND (tab IS NULL OR c.relname=tab)
    GROUP BY n.nspname,c.oid,c.relname,p.relname,k.oid
  LOOP
    RETURN QUERY EXECUTE format(
      'SELECT $1::text,%s,$2::text,$3::integer FROM %I.%I r
       WHERE %s AND NOT EXISTS (SELECT 1 FROM %I.%I p WHERE %s)',
      link.identity_expr,link.scope,link.child,link.present,link.scope,link.target,link.matches)
      USING link.child,link.target,link.ordinal;
  END LOOP;
END;
$bc$;
`;
