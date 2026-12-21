# Recover single-source reports

Use the [synthetic recovery exercise](../../../docs/ENTERPRISE-PILOT.md#recover-a-finance-or-quality-report) with two independent identities and a temporary service store.

- Before upgrade, release one finance bundle and one quality report. After upgrade, recover both with their original receipts. Compare the original exact results.
- Exercise two more releases and recoveries. Restart the service and repeat recovery. Require one recorded consumption per approval across these four operations.
- Attempt recovery before consumption, with another requester, as the reviewer, with either wrong digest and after changing the stored report. Check refusal after metric retirement, source mutation or permission loss. A failed check must never issue a fresh report.
- Separately, discard the browser response after the server commits each release. Check current status before explicit recovery. Compare both finance and grouped file digests and the quality JSON against the approved report. Revocation blocks later access. It cannot erase existing downloads.
