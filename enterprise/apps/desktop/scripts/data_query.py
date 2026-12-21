"""Compile the planner's closed operation vocabulary to parameterized SQL.

Column and table identities are resolved against the live catalog. No text
from a prompt or cell is executed as SQL, a Python program, or a file path.
"""
import ast
import decimal
from fractions import Fraction
import heapq
import math
import operator
import re
from data_readers import ident, check


def value(x):
    if x is None:
        return None
    if isinstance(x, float):
        if not math.isfinite(x):
            return None
        return str(x)
    if isinstance(x, decimal.Decimal):
        s = format(x,'f')
        return s.rstrip('0').rstrip('.') if '.' in s else s
    s = str(x)
    return s if len(s) <= 1000 else s[:999] + '…'


OPS = {ast.Add:('+',operator.add), ast.Sub:('-',operator.sub), ast.Mult:('*',operator.mul), ast.Div:('/',operator.truediv)}


def expression(raw, column, aggregate=None, program=None):
    """Separate row expressions from arithmetic on aggregate outputs."""
    check(isinstance(raw, str) and 0 < len(raw) <= 320, 'data_expression')
    names = []
    def mark(m):
        names.append(m[1])
        return '__column_' + str(len(names)-1)
    check('__column_' not in raw, 'data_expression')
    text = re.sub(r'\[([^\[\]]+)\]', mark, raw)
    check('#' not in text, 'data_expression')
    if aggregate:
        text = re.sub(r'\bcount\(\s*\*\s*\)', 'count()', text, flags=re.I)
    calls = 0
    def compile_one(x, depth=0, row=False):
        nonlocal calls
        check(depth < 10, 'data_expression')
        if isinstance(x, ast.Call):
            check(aggregate and not row and isinstance(x.func, ast.Name) and
                  not x.keywords and calls < 12, 'data_expression')
            op = x.func.id.casefold()
            check(op in ('sum','count','min','max','avg') and
                  (len(x.args)==1 or (op=='count' and not x.args)), 'data_expression')
            calls += 1
            arg = compile_one(x.args[0], depth+1, True) if x.args else '*'
            return aggregate(op, arg)
        if isinstance(x, ast.Name):
            check(not aggregate or row, 'data_expression')
            if re.fullmatch(r'__column_\d+', x.id):
                i = int(x.id[9:])
                check(i < len(names), 'data_expression')
                return column(names[i])
            return column(x.id)
        if isinstance(x, ast.Constant) and type(x.value) in (float, int):
            token = ast.get_source_segment(text, x)
            check(re.fullmatch(r'[0-9]{1,16}(?:\.[0-9]{1,12})?', token), 'data_expression')
            if program is not None and not row:
                program.append(Fraction(token))
            return token
        if isinstance(x, ast.UnaryOp) and isinstance(x.op, ast.USub):
            operand = compile_one(x.operand, depth+1, row)
            if program is not None and not row:
                program.append(operator.neg)
            return '(-' + operand + ')'
        if isinstance(x, ast.BinOp) and type(x.op) in OPS:
            a, b = compile_one(x.left, depth+1, row), compile_one(x.right, depth+1, row)
            symbol, operation=OPS[type(x.op)]
            if program is not None and not row:
                program.append(operation)
            if isinstance(x.op, ast.Div):
                return f'({a}/NULLIF({b},0))'
            return '('+a+symbol+b+')'
        raise ValueError('data_expression')
    try:
        result = compile_one(ast.parse(text, mode='eval').body)
        check(not aggregate or calls, 'data_expression')
        return result
    except (SyntaxError, RecursionError):
        raise ValueError('data_expression') from None


def ratio(total, count, out, label):
    if not count:
        return None
    with decimal.localcontext() as ctx:
        # The numerator can already have 38 significant digits. Preserve
        # these and leave enough room for fractional digits from an i64 count.
        ctx.prec = 64
        ctx.clear_flags()
        avg = decimal.Decimal(total) / count
        if ctx.flags[decimal.Inexact]:
            out['approximate'] = True
            out['warnings'].append(label+' rounded to 64 significant digits.')
        return avg


def calculate(program, fields):
    # Only the handful of aggregate results crosses into Python. Keep
    # rational arithmetic through a difference of means or nested ratios.
    stack = []
    for instruction in program:
        if isinstance(instruction, tuple):
            pos, avg = instruction
            raw = fields[pos]
            if raw is None:
                return None
            check(isinstance(raw, (int, decimal.Decimal, float)), 'data_types')
            if isinstance(raw, float):
                check(math.isfinite(raw), 'data_numeric')
            number = Fraction(str(raw))
            stack.append(number / fields[pos+1] if avg else number)
        elif isinstance(instruction, Fraction):
            stack.append(instruction)
        elif instruction is operator.neg:
            stack[-1] = -stack[-1]
        else:
            right = stack.pop()
            if instruction is operator.truediv and not right:
                return None
            stack[-1] = instruction(stack[-1], right)
    return stack[0]


def top_groups(cursor, limit, index, width, keys, descending, means, calculations):
    """DuckDB's floating point mean can change the winner before LIMIT.
    Use exact ratios for these rankings and keep only a bounded top set.
    """
    def rank(row):
        fields = row[width:]
        if index in means:
            i = means[index]
            n = fields[i+1]
            score = Fraction(fields[i])/n if n else None
        else:
            score = calculate(calculations[index], fields)
        tie = tuple((v is None,str(v)) for v in row[:keys])
        return score is None, -score if descending and score is not None else score, tie
    def groups():
        while batch := cursor.fetchmany(256):
            yield from batch
    return heapq.nsmallest(limit+1, groups(), key=rank)


def welch(summary, warnings):
    """Independent samples. Counts and standard deviations use each field's own valid rows."""
    n,a,sa,m,b,sb = summary
    check(min(n,m)>1 and sa is not None and sb is not None, 'data_statistics')
    se1, se2 = sa/math.sqrt(n), sb/math.sqrt(m)
    se = math.hypot(se1,se2)
    check(se>0 and math.isfinite(se), 'data_statistics')
    df = 1 / ((se1/se)**4/(n-1)+(se2/se)**4/(m-1))
    with decimal.localcontext() as ctx:
        ctx.prec=80
        diff = float(decimal.Decimal(a)/n - decimal.Decimal(b)/m)
    from scipy.special import stdtr, stdtrit
    t = diff/se
    margin = -float(stdtrit(df,.025))*se
    p = 2*float(stdtr(df,-abs(t)))
    check(all(math.isfinite(x) for x in (diff,t,p,margin)), 'data_numeric')
    warnings.append('Independent samples. 95% confidence interval for the difference of means, first minus second.')
    return ['Welch t','two-sided p','n1','n2','95% CI lower','95% CI upper'], [t,p,n,m,diff-margin,diff+margin]


def line(summary, x0, y0, forecast, warnings):
    """Fit on differences to preserve dispersion when levels exceed binary64 precision."""
    n, mean_x, slope, intercept, r2, sxx, syy = summary
    check(n >= (4 if forecast else 3) and sxx and sxx>0 and syy and syy>0 and
          all(v is not None and math.isfinite(v) for v in summary), 'data_statistics')
    check(-1e-10 <= r2 <= 1+1e-10, 'data_numeric')
    r2=max(0.,min(1.,r2))
    residual=syy*(1-r2)/(n-2)
    from scipy.special import stdtrit
    critical = -float(stdtrit(n-2,.025))
    with decimal.localcontext() as ctx:
        ctx.prec=64
        center=decimal.Decimal(y0)
        if forecast:
            margin = critical*math.sqrt(residual*(1+1/n+(n+1-mean_x)**2/sxx))
            estimate = center+decimal.Decimal(format(intercept+slope*(n+1),'.15g'))
            warnings.append('One-step linear extrapolation. 95% prediction interval assumes independent, normally distributed errors of constant variance.')
            fields=['next_period','slope','R²','observations','95% PI lower','95% PI upper']
            values=[estimate,slope,r2,n]
        else:
            margin=critical*math.sqrt(residual/sxx)
            estimate=decimal.Decimal(str(slope))
            warnings.append('Ordinary least squares. 95% slope interval assumes independent, normally distributed errors of constant variance. No causal inference.')
            fields=['slope','intercept','R²','observations','95% CI lower','95% CI upper']
            values=[slope,center+decimal.Decimal(str(intercept))-estimate*decimal.Decimal(x0),r2,n]
        check(math.isfinite(margin),'data_numeric')
        delta=decimal.Decimal(str(margin))
        return fields, values+[estimate-delta, estimate+delta]


def comparison(column, kind, op, raw, params):
    """Compare on the source's exact grid without rounding the threshold.

    A VARCHAR parameter compared with a BIGINT can be rounded *before*
    evaluation. Normalize off-grid predicates mathematically and bind a
    representable value of the source type. SQL NULL never qualifies.
    """
    check(op in ('=', '!=', '>', '<', '>=', '<='), 'data_filter')
    exact = re.fullmatch(r'DECIMAL\((\d{1,2}),(\d{1,2})\)',kind)
    widths = {'TINYINT':8,'SMALLINT':16,'INTEGER':32,'BIGINT':64,'HUGEINT':128}
    bits = widths.get(kind.removeprefix('U'))
    if not exact and not bits:
        params.append(raw)
        return f'{column} {op} ${len(params)}'
    check(isinstance(raw,str) and len(raw)<=1024 and
          re.fullmatch(r'[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d{1,3})?',raw,re.ASCII),'data_filter')
    if exact:
        precision, scale = map(int,exact.groups())
        check(0<=scale<=precision<=38,'data_filter')
        high = 10**precision-1
        low = -high
    else:
        scale = 0
        high = 2**(bits if kind.startswith('U') else bits-1)-1
        low = 0 if kind.startswith('U') else -high-1
    bound = Fraction(decimal.Decimal(raw))*10**scale
    nonnull = f'{column} IS NOT NULL'
    if bound < low or bound > high:
        match = op=='!=' or (op in ('>','>=') if bound<low else op in ('<','<='))
        return nonnull if match else 'FALSE'
    if bound.denominator!=1:
        if op in ('=','!='):
            return 'FALSE' if op=='=' else nonnull
        # For integer x, x < 1.5 and x <= 1.5 both mean x <= 1.
        op = '<=' if op in ('<','<=') else '>'
    value = math.floor(bound)
    if scale:
        digits=str(abs(value)).zfill(scale+1)
        value=('-' if value<0 else '')+digits[:-scale]+'.'+digits[-scale:]
    params.append(str(value))
    return f'{column} {op} CAST(${len(params)} AS {kind})'


def compute(conn, tables, plan, out):
    by_id = {t['id']: t for t in tables}
    def table(name):
        check(name in by_id, 'data_table')
        return by_id[name]
    base = table(plan['table'])
    other = table(plan['join']) if plan.get('join') else None
    check(not other or base is not other, 'data_join')
    used = [base] + ([other] if other else [])
    out['sources'] = [t['name'] for t in used]
    for t in used:
        out['warnings'].extend(t['warnings'])
    columns = [(t['id'], c['name'], c['type']) for t in used for c in t['columns']]
    observed = {}
    def field(name, owner=None):
        check(isinstance(name, str) and 0 < len(name) <= 1024, 'data_column')
        choices = [(t, k, ty) for t,k,ty in columns if (not owner or owner == t) and
                   name.casefold() in (k.casefold(), (t+'.'+k).casefold())]
        check(len(choices) == 1, 'data_column')
        t,k,ty = choices[0]
        col = ident(t)+'.'+ident(k)
        observed[col] = ty
        return col
    relation = ident(base['id'])
    right = None
    if other:
        left = field(plan['left'], base['id'])
        right = field(plan['right'], other['id'])
        rhs = ident(other['id'])
        # Dimension joins must not multiply facts, even when a filter would
        # conceal the duplication. Report unmatched keys before aggregation.
        if conn.execute(f'SELECT 1 FROM {rhs} WHERE {right} IS NOT NULL GROUP BY {right} HAVING count(*)>1 LIMIT 1').fetchone():
            raise ValueError('data_duplicate_join')
        relation += f' LEFT JOIN {rhs} ON {left}={right}'
    where, params = [], []
    check(len(plan['filters']) <= 16 and len(plan['metrics']) <= 12 and len(plan['group']) <= 10)
    for item in plan['filters']:
        col, op, v = field(item['column']), item['op'], item['value']
        check(isinstance(v,str) and len(v) <= 1024)
        if op in ('is_null','not_null'):
            where.append(col + (' IS NULL' if op == 'is_null' else ' IS NOT NULL'))
        elif op == 'contains':
            where.append(f'contains(lower(CAST({col} AS VARCHAR)),lower(${len(params)+1}))')
            params.append(v)
        else:
            where.append(comparison(col,observed[col],op,v,params))
    cond = (' WHERE '+' AND '.join(where)) if where else ''
    select, labels, groups, extra = [], [], [], []
    def project(sql, label):
        check(label not in labels, 'data_column')
        select.append(sql+' AS '+ident(label))
        labels.append(label)
    for group in plan['group']:
        date = re.fullmatch(r'(year|quarter|month|week|day)\((.+)\)',group)
        col = field(date[2] if date else group)
        groups.append(col if not date else f"date_trunc('{date[1]}',{col})")
        project(groups[-1],group)

    metrics = plan['metrics']
    special = any(m['op'] in ('forecast','regression','t_test') for m in metrics)
    scalar = bool(metrics) and not groups and not special
    # Conditional aggregates retain the original row count and all coverage
    # checks in one scan. Numbered parameters let every filter share values.
    mask = ' FILTER (WHERE '+' AND '.join(where)+')' if where else ''
    def agg(sql):
        return sql+mask if scalar else sql

    currencies = []
    if any(m['op'] in ('sum','mean','avg','sum_expr','calculate','forecast','regression','t_test',
                       'quantile','median','variance','stddev') for m in metrics):
        for t,k,_ in columns:
            if k.casefold() in ('currency','currency_code','ccy','מטבע','קוד מטבע'):
                currency = field(t+'.'+k)
                if currency not in groups:
                    currencies.append(currency)
    missing, pairs, means, offsets, anchors, calculations = {}, {}, {}, {}, {}, {}
    anchor_values, group_anchors = [], []
    warnings = out['warnings']

    def centered(col, paired=None):
        # Regressions/moments cast to DOUBLE. Shift *before* that cast so
        # nearby amounts above 2**53 do not collapse into one observation.
        # Only these operations need a bounded first-valid-value lookup.
        key = (col,paired)
        if key in anchors:
            return anchors[key]
        kind = observed[col]
        if kind in ('DOUBLE','FLOAT','REAL'):
            return col, 0
        match = re.fullmatch(r'DECIMAL\(\d+,(\d+)\)',kind)
        check(match or re.fullmatch(r'U?(?:TINY|SMALL|BIG|HUGE)?INT(?:EGER)?',kind),'data_types')
        target = f"DECIMAL(38,{int(match[1]) if match else 0})"
        if groups:
            # A single global offset would destroy small within-group
            # differences if other groups have much larger values.
            alias = 'a'+str(len(group_anchors))
            eligible = f' FILTER (WHERE {paired} IS NOT NULL)' if paired else ''
            group_anchors.append(f'min({col}){eligible} AS {alias}')
            ref = 'centers.'+alias
            shifted = f'(CAST({col} AS {target})-CAST({ref} AS {target}))'
            anchors[key] = (shifted, ref)
            return shifted, ref
        predicate = (cond+' AND ' if cond else ' WHERE ')+col+' IS NOT NULL'
        if paired:
            predicate += ' AND '+paired+' IS NOT NULL'
        first = conn.execute(f'SELECT {col} FROM {relation}{predicate} LIMIT 1',params).fetchone()
        if first is None:
            return col, 0
        offset = first[0]
        anchor_values.append(str(offset))
        ref = '$'+str(len(params)+len(anchor_values))
        shifted = f'(CAST({col} AS {target})-CAST({ref} AS {target}))'
        anchors[key] = (shifted, offset)
        return shifted, offset

    def calculation(op,arg):
        if arg!='*':
            missing.setdefault(arg,arg)
        program.append((len(extra),op=='avg'))
        if op=='avg':
            extra.extend((agg(f'sum({arg})'),agg(f'count({arg})')))
        else:
            extra.append(agg(f'{op}({arg})'))
        return agg(f'{op}({arg})')

    stat = None
    for metric in metrics:
        op, name, aux = metric['op'], metric['column'], metric['other']
        if op=='count' and name in ('','*'):
            project(agg('count(*)'),'count')
            continue
        if op in ('sum_expr','calculate') and '/' in name:
            warnings.append('Division by zero produces NULL. Aggregates exclude those values.')
            out['approximate'] = True
        if op=='calculate':
            program = []
            calculations[len(select)]=program
            project(expression(name,field,calculation,program),'calculate('+name+')')
            continue
        col = expression(name,field) if op=='sum_expr' else field(name)
        if op in ('sum','min','max','count'):
            sql = agg(f'{op}({col})')
        elif op in ('avg','mean'):
            sql = agg(f'avg({col})')
            if observed[col] in ('FLOAT','DOUBLE','REAL'):
                out['approximate'] = True
            else:
                # Keep the database's ordering expression, but reconstruct
                # the displayed mean from its exact numerator and count.
                means[len(select)] = len(extra)
                extra.extend((agg(f'sum({col})'),agg(f'count({col})')))
        elif op=='distinct':
            sql = agg('count(DISTINCT '+col+')')
        elif op=='missing':
            sql = agg('count(*)')+'-'+agg('count('+col+')')
        elif op=='sum_expr':
            sql = agg('sum('+col+')')
        elif op in ('stddev','variance','quantile','median'):
            shifted, offset = centered(col)
            if op in ('stddev','variance'):
                function = 'var_samp' if op=='variance' else 'stddev_samp'
                sql = agg(f'{function}({shifted})')
            else:
                p = '0.5' if op=='median' else aux
                check(isinstance(p,str) and re.fullmatch(r'(?:0|0?\.[0-9]{1,16}|1(?:\.0{1,16})?)',p),'data_statistics')
                sql = agg(f'quantile_cont(CAST({shifted} AS DOUBLE),{p})')
                if isinstance(offset,str):
                    extra.append(f'first({offset})')
                    offset = (len(extra)-1,)
                offsets[len(select)] = offset
            out['approximate'] = True
        elif op=='correlation':
            x=field(aux)
            yy,_=centered(col,x)
            xx,_=centered(x,col)
            sql=agg(f'corr({yy},{xx})')
            pairs[name+', '+aux]=(col,x)
            out['approximate']=True
        elif op in ('forecast','t_test','regression'):
            check(not groups and len(metrics)==1, 'data_statistics')
            x = field(aux)
            yy,y0 = centered(col,x if op=='regression' else None)
            if op=='forecast':
                valid = re.fullmatch(r'DECIMAL\(\d+,\d+\)|U?(?:TINY|SMALL|BIG|HUGE)?INT(?:EGER)?|DOUBLE|FLOAT|REAL|DATE|TIMESTAMP.*',observed[x])
                check(valid,'data_statistics')
                ordered = (f'SELECT {yy} AS y, row_number() OVER (ORDER BY {x}) AS i, '
                           f'{x} AS tick, lag({x}) OVER (ORDER BY {x}) AS prev FROM {relation}{cond}')
                xx,yy,x0 = 'i','y',0
                target = '('+ordered+')'
                prefix = 'count(*),count(y),count(DISTINCT tick),count(DISTINCT (tick-prev)),'
            else:
                xx,x0 = centered(x,col if op=='regression' else None)
                target = relation+cond
                prefix = 'count(*),'
            if op=='t_test':
                stats = ','.join(f'count({z}),sum({z}),stddev_samp({v})' for z,v in ((col,yy),(x,xx)))
            else:
                args = yy+','+xx
                stats = ','.join(f'regr_{f}({args})' for f in ('count','avgx','slope','intercept','r2','sxx','syy'))
            stat = (op,name,aux,x0,y0)
            sql = f'SELECT {prefix}{stats} FROM {target}'
            break
        else:
            raise ValueError('data_metric')
        suffix = ', '+aux if op in ('correlation','quantile') else ''
        project(sql, op+'('+name+suffix+')')
        if op not in ('missing','count','correlation'):
            missing[name] = col
    if not select and not stat:
        for t,k,_ in columns[:12]:
            project(field(t+'.'+k), t+'.'+k if other else k)

    coverage = ['count(*)','count(*)'+mask]
    if right:
        coverage.append(f'count(*)-count({right})')
    coverage += [f'count(DISTINCT {k})'+mask for k in currencies]
    coverage += [f'count({v})'+mask for v in missing.values()]
    coverage += [f'count(CASE WHEN {y} IS NOT NULL THEN {x} END)'+mask for y,x in pairs.values()]

    def check_counts(counts):
        total,matched,*counts=counts
        if right:
            gaps=counts.pop(0)
            if gaps:
                warnings.append(f'Unmatched left rows: {gaps}')
        for _ in currencies:
            check(counts.pop(0)<=1,'data_currency')
        for name in missing:
            n=matched-counts.pop(0)
            if n:
                warnings.append(f'{name}: {n} null values excluded')
        for pair in pairs:
            n=matched-counts.pop(0)
            if n:
                warnings.append(f'{pair}: {n} incomplete pairs excluded')
        return total,matched

    if not scalar:
        total,matched=check_counts(conn.execute(f"SELECT {','.join(coverage)} FROM {relation}",params).fetchone())
    arguments = params+anchor_values
    if not stat:
        if group_anchors:
            keys=[f'{g} AS g{i}' for i,g in enumerate(groups)]
            join=' AND '.join(f'{g} IS NOT DISTINCT FROM centers.g{i}' for i,g in enumerate(groups))
            anchors_sql=f"SELECT {','.join(keys+group_anchors)} FROM {relation}{cond} GROUP BY {','.join(groups)}"
            relation += f' JOIN ({anchors_sql}) AS centers ON {join}'
        suffix = (' GROUP BY '+','.join(groups)) if groups else ''
        exact_sort = None
        if plan['sort']:
            key = plan['sort']
            matches = [i for i,n in enumerate(labels) if n.casefold()==key.casefold()]
            if not matches:
                matches = [i for i,n in enumerate(labels) if '(' in n and n.split('(',1)[1][:-1].casefold()==key.casefold()]
            check(len(matches)==1, 'data_sort')
            index = matches[0]
            if groups and (index in means or index in calculations):
                exact_sort=index
            else:
                suffix += ' ORDER BY '+str(index+1)+(' DESC' if plan['descending'] else ' ASC')+' NULLS LAST'
                for i in range(len(groups)):
                    if i!=index:
                        suffix += ','+str(i+1)
        elif groups:
            suffix += ' ORDER BY '+','.join(str(i+1) for i in range(len(groups)))
        limit = plan['limit'] or 40
        check(type(limit) is int and 1<=limit<=100, 'data_limit')
        projection = select+extra+(coverage if scalar else [])
        sql = f"SELECT {','.join(projection)} FROM {relation}{'' if scalar else cond}{suffix}"
        if exact_sort is None:
            sql += f' LIMIT {limit+1}'
            rows = conn.execute(sql,arguments).fetchall()
        else:
            rows=top_groups(conn.execute(sql,arguments),limit,exact_sort,len(labels),len(groups),
                            plan['descending'],means,calculations)
            warnings.append('Ranked by unrounded aggregate values before limiting the result.')
        if scalar:
            check(len(rows)==1,'data_statistics')
            total,matched=check_counts(rows[0][-len(coverage):])
        out['limited'] = len(rows)>limit
        out['rows'] = []
        for row in rows[:limit]:
            display=list(row[:len(labels)])
            for index,pos in means.items():
                begin=len(labels)+pos
                display[index]=ratio(row[begin],row[begin+1],out,'Mean')
            for index,program in calculations.items():
                result=calculate(program,row[len(labels):])
                display[index]=None if result is None else ratio(result.numerator,result.denominator,out,'Aggregate expression')
            for index,offset in offsets.items():
                if display[index] is not None:
                    with decimal.localcontext() as ctx:
                        ctx.prec=64
                        if isinstance(offset,tuple):
                            offset=row[len(labels)+offset[0]]
                        check(math.isfinite(display[index]),'data_numeric')
                        display[index] = decimal.Decimal(offset)+decimal.Decimal(format(display[index],'.15g'))
            for i,v in enumerate(display):
                if isinstance(v,float) and not math.isfinite(v):
                    check(not scalar,'data_statistics')
                    warnings.append(f'{labels[i]} undefined for at least one group.')
                    display[i]=None
                elif isinstance(v,float) and labels[i].startswith('correlation('):
                    check(abs(v)<=1+1e-10,'data_numeric')
                    display[i] = min(1.,max(-1.,v))
                if v is None and labels[i].startswith(('stddev(','variance(','correlation(')):
                    warnings.append(f'{labels[i]} needs enough valid observations and nonconstant inputs for correlation.')
            out['rows'].append([value(x) for x in display])
        if metrics and any(t in ('FLOAT','DOUBLE','REAL') for t in observed.values()):
            out['approximate'] = True
    else:
        scanned,*summary = conn.execute(sql,arguments).fetchone()
        check(scanned==matched,'data_changed')
        out['approximate'] = True
        op,y,x,x0,y0 = stat
        if op=='t_test':
            for key,count in ((y,summary[0]),(x,summary[3])):
                if count<matched:
                    warnings.append(f'{key}: {matched-count} null values excluded')
            labels,result=welch(summary,warnings)
        else:
            if op=='forecast':
                valid,ticks,steps,*summary=summary
                check(matched==valid==ticks and steps==1,'data_statistics')
            elif summary[0]<matched:
                warnings.append(f'{matched-summary[0]} incomplete pairs excluded')
            labels,result=line(summary,x0,y0,op=='forecast',warnings)
        out['rows'] = [[value(x) for x in result]]
    out.update(columns=labels,matched=str(matched),total=str(total),sql=sql,parameters=arguments)
    if not matched:
        warnings.append('No matching records')
    if any('…' in (s or '') for row in out['rows'] for s in row):
        warnings.append('Long cells abbreviated for display')
