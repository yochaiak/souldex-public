#[test]
fn byte_exact_context_only() {
    for signature in ["tax", "maximum", "width", "toMillis", "grade", "משקל"] {
        for pad in [" ", "  ", "    ", "\t"] {
            let old = format!("export function {signature}(v: number) {{\n{pad}const adjusted = v - 2;\n{pad}return adjusted;\n}}\n");
            let fixed = old.replace("v - 2", "v + 2");
            for site in [
                "v - 2",
                "const adjusted = v - 2;",
                &format!("{pad}const adjusted = v - 2;\n"),
            ] {
                let start = old.find(site).unwrap();
                let end = start + site.len();
                let narrowed = clip(&old, start, end, &fixed);
                assert_eq!(old.replacen(site, narrowed, 1), fixed);
                let expanded = fixed.replace("return adjusted", "return 0");
                assert_eq!(clip(&old, start, end, &expanded), expanded);
                assert_eq!(clip(&old, start, end, ""), "");
                assert_eq!(clip(&old, start, end, "v + 2"), "v + 2");
            }
        }
    }
}
