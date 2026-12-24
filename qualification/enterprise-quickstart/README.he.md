# התחלה מהירה עם SOULDEX Enterprise ‏0.23.0

[English](README.md)

**הערה מ־24 בדצמבר 2026.** המדריך הזה מתאים ל־Enterprise ‏0.23.0. הגרסה הנוכחית היא [0.27.0](https://github.com/yochaiak/souldex-public/releases/tag/enterprise-v0.27.0), ויש לה [תיעוד בדיקות](../enterprise-release/0.27.0/README.md) משלה, באנגלית.

מתחילים בבדיקת תקינות המקור, ההרשאות ושחזור יומן הביקורת. המסלול הזה פועל ללא מודל וללא סביבת חישוב מנוהלת. אם יש לכם סביבת חישוב שאושרה בנפרד, אפשר להמשיך לחישוב תקציב לדוגמה ולבדיקת שחזור דוח. המקור שפורסם נבדק באופן עצמאי על Apple silicon עם macOS 26.2, על גבי שירות מקומי עם זהויות זמניות. סביבת החישוב המנוהלת בגרסה הזאת מחייבת macOS על Apple silicon. זהויות ייצור, פריסה על כמה מחשבים ומעבר בין גרסאות דורשים אימות נפרד.

## אימות ובנייה של חבילת המקור

נדרשים Apple silicon עם macOS, ‏Rust ו־Cargo בגרסה ‎1.97.1‎, כלי קישור מקומי, OpenSSL, ‏Python 3 ו־Python 3.11. הורידו את שלושת הקבצים לתיקייה חדשה. קובץ המקור הגדול מיועד לבנייה. קובץ המקור הקטן של השער הוא העותק שצריך להתאים בייט־לבייט לתשובה של `GET /source`. השוו את שני הקבצים מול קובץ ה־SHA-256 של הגרסה הרשמית לפני החילוץ. [חבילת המקור](https://github.com/yochaiak/souldex-public/releases/download/enterprise-v0.23.0/SOULDEX-Enterprise-0.23.0-source.zip) · [קובץ המקור הצפוי מהשער](https://github.com/yochaiak/souldex-public/releases/download/enterprise-v0.23.0/SOULDEX-Enterprise-0.23.0-gateway-source.zip) · [קובץ אימות SHA-256](https://github.com/yochaiak/souldex-public/releases/download/enterprise-v0.23.0/SOULDEX-Enterprise-0.23.0-SHA256SUMS.txt)

```sh
shasum -a 256 -c SOULDEX-Enterprise-0.23.0-SHA256SUMS.txt &&
unzip -q SOULDEX-Enterprise-0.23.0-source.zip &&
cd souldex-enterprise &&
python3.11 -IBS verify-kit.py
```

האימות צריך למצוא התאמה של 192 קבצים ברשימת החבילה. אם התלויות הנעולות אינן זמינות מקומית, הכינו את המטמון על מחשב מורשה שמחובר לרשת באמצעות `cargo fetch --locked` מתוך אותה חבילת מקור. בבדיקה על התקנה נקייה הושוו 229 חבילות Rust לקובץ הנעילה. השתמשו במטמון שהוכן והריצו את הפקודות הבאות מתוך תיקיית המקור שחילצתם. [דרישות הבנייה והמקור המתאים לשער](https://github.com/yochaiak/souldex-public/blob/enterprise-v0.23.0/enterprise/BUILD.md)

```sh
CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 cargo build --offline --locked -j 1 -p souldex-enterprise
python3.11 -IBS crates/enterprise/tests/source_offer.py target/debug/souldex-enterprise \
  --expected-archive ../SOULDEX-Enterprise-0.23.0-gateway-source.zip
```

בדיקת המקור צריכה לזהות 171 קבצים ולהתאים במדויק לקובץ הקטן שהורדתם.

## בדיקת תקינות ללא מודל

התרגיל יוצר זהויות ונתוני דוגמה זמניים. השירות מאזין רק לכתובת המקומית של המחשב ונעצר בסיום. בהרצה נוספת השתמשו בשמות פלט חדשים. שמרו את קובצי ה־JSON וה־HTML באופן מקומי. [תרגיל אימות שלמות המקור](https://github.com/yochaiak/souldex-public/blob/enterprise-v0.23.0/enterprise/evaluation/enterprise/README.md#first-success)

```sh
python3.11 -IBS evaluation/enterprise/pilot.py --binary target/debug/souldex-enterprise \
  --report integrity.json --html integrity.html
```

פתחו את `integrity.html` במחשב. מצב הבדיקה הצפוי הוא `source integrity only`. המתכנן יכול לאמת את המקור (200). המבקר יכול לקרוא את יומן הביקורת (200), אך אימות המקור חסום בפניו (403). בקשה לקריאת היומן ללא זהות מזוהה נדחית (401). התרגיל משווה את המקור ואת שרשרת הביקורת לאחר העתקה כשהשירות עצור. בבדיקה נפרדת מדיניות ישנה נדחתה לפני פתיחת המאזין. השירות עלה תחת המדיניות העדכנית, וזהות שהרשאתה בוטלה נדחתה גם אחרי ההפעלה מחדש. [שחזור מוגן תחת ההרשאות העדכניות](https://github.com/yochaiak/souldex-public/blob/enterprise-v0.23.0/enterprise/crates/enterprise/RESTORE-RECONNECT.md)

## מסלול כספי עם סביבת חישוב נפרדת ל־Apple silicon

השתמשו בסביבת חישוב עצמאית שעברה בדיקה נפרדת ובערך ה־SHA-256 המדויק של `runtime-manifest.json` שקיבלתם בנפרד ממנהל המערכת. חבילת המקור כוללת את קוד סביבת החישוב ואת הצהרות התלויות. המפעיל מספק את החבילה המאושרת, Homebrew CPython 3.11 תואם, DuckDB 2.0.1 ואת רשימת רכיבי המארח שאושרו. השאירו לפחות 20 GiB פנויים בדיסק הפנימי, ועוד מקום לבנייה ולגיבוי. השתמשו בנתוני דוגמה בלבד. [הדרישות לסביבת חישוב עצמאית](https://github.com/yochaiak/souldex-public/blob/enterprise-v0.23.0/enterprise/crates/enterprise/DEPLOYMENT.md#standalone-managed-runtime)

הגדירו את `standalone_runtime` לנתיב המוחלט של החבילה המאושרת ואת `trusted_manifest_sha256` לערך שקיבלתם בנפרד. המשיכו רק אם האימות המקדים של השער מצליח.

```sh
binary=target/debug/souldex-enterprise
"$binary" verify-standalone-runtime "$standalone_runtime" "$trusted_manifest_sha256" &&
python3.11 -IBS evaluation/enterprise/pilot.py --binary "$binary" \
  --standalone-runtime "$standalone_runtime" --standalone-digest "$trusted_manifest_sha256" \
  --report finance.json --html finance.html
```

סכומי הדוגמה הם 16,000.00 ש״ח ל־2024 ו־18,000.00 ש״ח ל־2025, הפרש של 2,000.00 ש״ח. אישור עצמי של המתכנן חייב להידחות, והאישור ניתן בידי סוקר נפרד. בקשה חוזרת עם אותו מפתח לביצוע חד־פעמי מחזירה את אותה אסמכתה. שמרו באופן פרטי את `finance.json` ואת `finance.html` כראיות מקומיות. [נתוני הדוגמה, מהלך האישור והתוצאות הצפויות](https://github.com/yochaiak/souldex-public/blob/enterprise-v0.23.0/enterprise/evaluation/enterprise/README.md#run-the-approved-calculation)

## שחזור הדוח שאושר

אחרי שתשובת השחרור נקטעה, היכנסו בזהות המבקשת המקורית. בחרו במקור שהותר לפעולה ופתחו את **דוחות כספיים**. הזינו את מזהה האישור ובחרו **בדיקת מצב אישור כספי**. אם הפעולה כבר הושלמה, בחרו **שחזור קבצים כספיים ששוחררו**. בבדיקת הדפדפן בעברית ובאנגלית חזרו אותם קובצי CSV ו־JSON ואותה אסמכתה של מימוש האישור. לאחר ביטול הרשאת הייצוא הגישה לקבצים וללחצני ההורדה נחסמה. תרגיל מקומי נפרד אימת שחזור מדויק אחרי הפעלה מחדש של השירות. אם שחזרתם את המקור לעותק פיזי חדש, בדקו מחדש את ההרשאות העדכניות והריצו חישוב חדש לקבלת אסמכתה חדשה. [שחזור הדוח המדויק](https://github.com/yochaiak/souldex-public/blob/enterprise-v0.23.0/enterprise/docs/REPORT-REOPEN.md) · [בדיקת הפעלה מחדש וביטול הרשאות](https://github.com/yochaiak/souldex-public/blob/enterprise-v0.23.0/enterprise/crates/enterprise/DEPLOYMENT.md#reproduce-the-synthetic-ministry-workflow)

[הגרסה שפורסמה](https://github.com/yochaiak/souldex-public/releases/tag/enterprise-v0.23.0) · [מדריך המפעיל](https://github.com/yochaiak/souldex-public/blob/enterprise-v0.23.0/enterprise/evaluation/enterprise/OPERATIONS.md) · [בדיקת התקינות הפומבית](https://github.com/yochaiak/souldex-public/tree/main/qualification/enterprise-source)
