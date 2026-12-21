# Recover an interrupted grouped release

Use two synthetic sources in a temporary environment. The same owner requests the approved bytes again under the original live decision. A recovery does not consume the approval a second time.

1. Before consumption, expect recovery to fail. Release the exact files once and record both the report and consumption digests.
2. Try a reversed source order, another requester, the reviewer, an incorrect record digest and an incorrect consumption digest. None should receive files.
3. Recover twice as the original requester, restart the service, then recover again. Each response must match the first release exactly, including its original consumption receipt. Count exactly one approval_consumed event for this approval.
4. Withhold access on a changed stored record or revoked source. Approval tests also cover expiry of a shorter reviewer decision.
5. In the browser exercise, discard the response only after the local service has recorded consumption. Check the current status in the requester UI and recover explicitly. Confirm both downloads match their approved digests. Workspace, source and approval controls must remain locked while the response is pending.

See [the grouped report walkthrough](../../../docs/ENTERPRISE-PILOT.md#recover-an-interrupted-delivery) for the two fixture options. Other kinds of report require their own recovery procedure.
