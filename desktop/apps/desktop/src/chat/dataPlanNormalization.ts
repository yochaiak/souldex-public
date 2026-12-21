import type {DataCatalog,DataPlan,DatasetRef} from './dataTypes'

// A comma or horizontal spacing has no document-token meaning. Only a
// complete native catalog for one currently granted pure tabular file
// proves that the unused document-search field cannot affect this query.
export function unusedTableTerms(plan:DataPlan,catalog:DataCatalog,refs:DatasetRef[]){
  const grant=refs[0],table=catalog.tables[0],formats=grant?.formats
  return plan.kind==='query'&&plan.format==='none'&&plan.table===table?.id&&!plan.join&&!plan.left&&!plan.right&&
    !plan.sql&&!plan.program&&plan.metrics.length>0&&plan.terms.length<=256&&/^[, \t]+$/u.test(plan.terms)&&
    refs.length===1&&grant.files===1&&!grant.live&&!grant.skipped&&grant.version===catalog.version&&
    !!formats&&Object.keys(formats).length===1&&Object.entries(formats).every(([kind,n])=>
      ['csv','tsv','parquet','arrow','feather'].includes(kind)&&n===1)&&
    catalog.total===1&&catalog.tables.length===1&&catalog.skipped===0&&catalog.partial===false&&
    table.id==='t0'&&table.kind==='table'&&table.columnCount===table.columns.length&&!catalog.bundle&&!catalog.partition
}

export function normalizeTableTerms(plan:DataPlan,catalog:DataCatalog,refs:DatasetRef[]){
  if(!unusedTableTerms(plan,catalog,refs))return false
  plan.terms=''
  return true
}
