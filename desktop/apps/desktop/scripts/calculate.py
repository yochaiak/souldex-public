"""Bounded offline CAS worker. Parse the expression into SymPy objects directly."""
import json
import re
import resource
import sys
from decimal import Decimal

resource.setrlimit(resource.RLIMIT_CPU, (4, 4))
resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
sys.path.append("/opt/homebrew/lib/python3.11/site-packages")

import mpmath
import sympy as s

if s.__version__ != "1.14.0" or mpmath.__version__ != "1.3.0":
    sys.exit(1)

NAMES = {k: s.Symbol(k) for k in "xyztabcn"}
CONSTANTS = {**NAMES, "pi": s.pi, "e": s.E, "i": s.I}
FUNCTIONS = {
    "sin": s.sin, "cos": s.cos, "tan": s.tan,
    "asin": s.asin, "acos": s.acos, "atan": s.atan,
    "sinh": s.sinh, "cosh": s.cosh, "tanh": s.tanh,
    "sqrt": s.sqrt, "abs": s.Abs, "ln": s.log, "log": s.log,
    "exp": s.exp, "floor": s.floor, "ceil": s.ceiling,
}
TOKEN = re.compile(r"(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|[a-z]+|\*\*|[-+*/^!()]")


def require(condition, error="invalid"):
    if not condition:
        raise ValueError(error)


def number(text):
    require(len(text) <= 80)
    n = Decimal(text)
    require(n.is_finite() and abs(n.as_tuple().exponent) <= 100)
    return s.Rational(*n.as_integer_ratio())


def checked(x):
    require(not x.has(s.zoo, s.oo, -s.oo, s.nan), "domain")
    require(s.count_ops(x) <= 300)
    require(all(max(abs(a.p).bit_length(), a.q.bit_length()) <= 4096 for a in x.atoms(s.Rational)))
    require(all(abs(e.exp) <= 1024 for e in x.atoms(s.Pow) if e.exp.is_Integer))
    return x


def factorial(x):
    require(x.is_Integer and 0 <= x <= 300)
    return s.factorial(x)


class Expression:
    def __init__(self, text, polynomial):
        require(type(text) is str and text.isascii() and 0 < len(text) <= 512)
        self.polynomial = polynomial
        self.tokens = []
        i = 0
        while i < len(text):
            if text[i] == " ":
                i += 1
                continue
            match = TOKEN.match(text, i)
            require(match and len(self.tokens) < 120)
            self.tokens.append(match.group())
            i = match.end()
        self.index = 0

    def peek(self):
        if self.index < len(self.tokens):
            return self.tokens[self.index]
        return ""

    def take(self):
        value = self.peek()
        require(value)
        self.index += 1
        return value

    def parse(self, level=0, depth=0):
        require(depth <= 24)
        item = self.take()
        if item in ("+", "-"):
            x = self.parse(25, depth + 1)
            if item == "-":
                x = -x
        elif item == "(":
            x = self.parse(0, depth + 1)
            require(self.take() == ")")
        elif item in FUNCTIONS or item == "factorial":
            require(self.take() == "(")
            arg = self.parse(0, depth + 1)
            require(self.take() == ")")
            require(not self.polynomial or not arg.free_symbols)
            if item in ("floor", "ceil"):
                require(arg.is_Rational)
            x = checked(factorial(arg) if item == "factorial" else FUNCTIONS[item](arg))
        elif item in CONSTANTS:
            x = CONSTANTS[item]
        else:
            require(item[0].isdigit() or item[0] == ".")
            x = number(item)
        while True:
            op = self.peek()
            implicit = op == "(" or op.isalpha()
            if implicit:
                op = "*"
            power = {"!": 40, "^": 30, "**": 30, "*": 20, "/": 20, "+": 10, "-": 10}.get(op, -1)
            if power < level:
                return x
            if not implicit:
                self.take()
            if op == "!":
                x = factorial(x)
                continue
            y = self.parse(power if op in ("^", "**") else power + 1, depth + 1)
            if op in ("^", "**"):
                if self.polynomial and x.free_symbols:
                    require(y.is_Integer and y >= 0)
                if y.is_number:
                    require(y.is_Rational and abs(y) <= 1024 and y.q <= 1000)
                if x.is_Rational and y.is_Integer:
                    require(max(x.p.bit_length(), x.q.bit_length()) * abs(y) <= 8192)
                require(not (x == 0 and y == 0), "domain")
                x = x ** y
            elif op == "/":
                require(y != 0, "domain")
                require(not self.polynomial or not y.free_symbols)
                x /= y
            elif op == "*":
                x *= y
            else:
                x = x + y if op == "+" else x - y
            checked(x)


def expression(text, polynomial=False):
    reader = Expression(text, polynomial)
    x = reader.parse()
    require(not reader.peek())
    return checked(x)


def array(text, action):
    if not text.startswith("["):
        text = "[" + text + "]"
    values = json.loads(text, parse_int=number, parse_float=number)
    scalar = lambda x: isinstance(x, s.Rational)
    require(isinstance(values, list))
    if action in ("mean", "median", "std", "stdev"):
        require(1 <= len(values) <= 128 and all(map(scalar, values)))
        n = len(values)
        if action == "median":
            values.sort()
            return (values[n // 2] + values[(n - 1) // 2]) / 2
        avg = sum(values) / n
        if action == "mean":
            return avg
        require(n > 1 or action == "std", "domain")
        return s.sqrt(sum((x - avg) ** 2 for x in values) / (n - int(action == "stdev")))
    require(1 <= len(values) <= 8)
    require(all(isinstance(row, list) and 1 <= len(row) == len(values[0]) <= 8
                and all(map(scalar, row)) for row in values))
    mat = s.Matrix(values)
    if action == "rank":
        return s.Integer(mat.rank())
    require(mat.rows == mat.cols)
    if action == "det":
        return mat.det()
    if action == "inverse":
        require(mat.det() != 0, "singular")
        inverse = mat.inv()
        require(mat * inverse == s.eye(mat.rows))
        return inverse
    require(action == "eigenvalues" and mat.rows <= 4)
    return s.Tuple(*mat.eigenvals(multiple=True))


def compute(request):
    action = request["action"]
    text = request["expression"]
    require(type(text) is str and 0 < len(text) <= 512)
    if action in ("mean", "median", "std", "stdev", "det", "inverse", "rank", "eigenvalues"):
        return array(text, action)
    if action == "solve":
        equations = text.split(",")
        require(1 <= len(equations) <= 6)
        values = []
        for equation in equations:
            sides = equation.split("=")
            require(len(sides) <= 2)
            left = expression(sides[0], True)
            right = expression(sides[1], True) if len(sides) == 2 else s.S.Zero
            values.append(checked(left - right))
        if len(values) > 1:
            variables = sorted(set().union(*(v.free_symbols for v in values)), key=str)
            require(1 <= len(variables) <= 6 and not request.get("variable"))
            solution = s.linsolve(values, variables)
            if not solution:
                return s.S.EmptySet
            point = dict(zip(variables, next(iter(solution))))
            require(all(s.simplify(v.subs(point, simultaneous=True)) == 0 for v in values))
            return s.Tuple(*(s.Eq(k, v, evaluate=False) for k, v in point.items()))
        value = values[0]
        if not value.free_symbols and not re.search("[xyztabcn]", text):
            return s.Eq(left, right)
    else:
        value = expression(text)
    if action == "evaluate":
        return value
    if action == "simplify":
        return s.simplify(value)
    if action in ("expand", "factor"):
        # Refuse expressions whose full expansion is too large even if
        # their compact tree contains only a few operators.
        require(len(value.free_symbols) <= 3 and value.is_polynomial())
        require(all(e.exp.is_Integer and e.exp <= 20 for e in value.atoms(s.Pow)))
        return s.expand(value) if action == "expand" else s.factor(value)
    variable = request.get("variable")
    if variable is None:
        require(len(value.free_symbols) <= 1, "variable")
        var = next(iter(value.free_symbols), NAMES["x"])
    else:
        var = NAMES[variable]
    if action == "solve":
        require(value.free_symbols <= {var} and value.is_polynomial(var))
        if value == 0:
            return s.S.Complexes
        require(s.degree(value, var) <= 4)
        roots = s.solveset(value, var, domain=s.S.Complexes)
        require(roots.is_finite_set)
        require(all(s.simplify(value.subs(var, root)) == 0 for root in roots))
        return roots
    if action == "derivative":
        return s.diff(value, var)
    if action == "integral":
        require(s.count_ops(value) <= 32)
        bounds = request.get("bounds")
        if bounds is not None:
            require(isinstance(bounds, list) and len(bounds) == 2)
            a, b = map(expression, bounds)
            require(a.is_real and b.is_real and not a.free_symbols and not b.free_symbols)
            result = s.integrate(value, (var, a, b))
        else:
            result = s.integrate(value, var)
            require(s.simplify(s.diff(result, var) - value) == 0)
        require(not result.has(s.Integral))
        return result
    raise ValueError("invalid")


def render(request):
    result = compute(request)
    checked(result)
    exact = str(result)
    latex = s.latex(result)
    require(len(exact) + len(latex) <= 8000)
    if request["action"] == "integral" and "bounds" not in request:
        latex += " + C"
    response = dict(exact=exact, latex=latex)
    if isinstance(result, s.Expr) and result.is_number and result.is_real and not result.is_Integer:
        approx = result.evalf(12)
        if approx.is_finite:
            response["approx"] = s.latex(approx)
    return response


if __name__ == "__main__":
    try:
        print(json.dumps(render(json.load(sys.stdin))))
    except Exception as error:
        code = str(error)
        print(json.dumps(dict(error=code if code in ("domain", "variable", "singular") else "invalid")))
