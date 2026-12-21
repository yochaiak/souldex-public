// Generated development suites only. Every module has two exported functions.
// The responsible line moves across the test and the order of the functions flips.
pub fn sample(i: usize) -> (String, String, usize, String) {
    let name = format!("adjust{i}");
    let subject = format!("export function {name}(n: number): number {{\n  return n - 7\n}}\n");
    let other = "export function stable(n: number): number { return n * 3 }\n";
    let gap = "// unrelated helper\n".repeat(205);
    let source = if i.is_multiple_of(2) {
        format!("{subject}{gap}{other}")
    } else {
        format!("{other}{gap}{subject}")
    };
    let mut test = format!(
        "import assert from 'node:assert/strict'\nimport {{stable, {name}}} from './rates.ts'\n"
    );
    let line = 3 + (i * 53) % 221;
    for j in 0..221 {
        let stmt = if j + 3 == line {
            format!("assert.equal({name}({j}), {})\n", j + 7)
        } else {
            format!("assert.equal(stable({j}), {})\n", j * 3)
        };
        test.push_str(&stmt);
    }
    (source, test, line, name)
}
