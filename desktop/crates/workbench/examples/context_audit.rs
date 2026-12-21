// Offline development probe. Reads only a deterministic synthetic fixture.
#[path = "../src/context.rs"]
mod context;
#[path = "../../../qa/workbench/context_fixture.rs"]
mod fixture;

fn main() {
    for i in 0..40 {
        let (source, test, line, name) = fixture::sample(i);
        let goal = if i % 4 < 2 {
            "Fix the reported failure"
        } else {
            "תיקון הבדיקה שנכשלה"
        };
        let obs = serde_json::json!([
            false,
            "ERR_ASSERTION",
            "actual and expected values differ",
            format!("at <anonymous> (/work/rates.test.ts:{line}:8)")
        ]);
        let view = context::test_view(&test, "rates.test.ts", &obs).unwrap();
        assert_eq!(view.line, Some(line));
        let visible = view.text;
        let selection = context::excerpt(&source, goal, &test, &view.anchors);
        println!(
            "{}",
            serde_json::json!({"id":i,"text":visible,"anchor":visible.contains(&format!("assert.equal({name}(")),"localized":selection.is_ok_and(|s|s.contains(&format!("function {name}(")))})
        );
    }
}
