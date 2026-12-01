# Phase 7 Shifts integration spike

**Status** · Documentation reviewed and synthetic tests run. Tenant spike pending. No test Team, tenant credential binding, or test destinations were supplied with this checkout.

| Contract | Documentation finding | Disposable Team evidence still required |
|---|---|---|
| Schedule, roster, groups | Group records expose `isActive` and `userIds`. The example time-off range filter uses containment, which can omit overlapping leave. | Read host schedule and timezone, check stable IDs, group membership, collection paging and limits. |
| Publish shifts | v1.0 documents creating a shared shift and replacing a shift with PUT. PUT can return 204. Shared and draft payloads are distinct. | Create shared, GET and confirm publication, PUT and GET, DELETE and confirm absence. Verify theme, employee notifications, and whether any staged revisions remain. Run the approved 100-create test with cleanup on a disposable schedule. |
| Confirmed leave | `sharedTimeOff` is visible to the employee. A staged deletion takes effect on share. The list example omits the inherited ID, which the resource schema describes. | Confirm actual IDs, shared and draft data, direct leave, partial and multi-day intervals, and cancellation. Confirm if staged deletion still appears until share. |
| Unattended approval | Microsoft documents the end of app-only support for v1.0 `/approve` on January 1, 2026. The documented unattended replacement is beta `/approveForUser`. The expanded specification requires v1.0. | Owner must approve a supported approach. Verify the chosen endpoint, actor, consent, readback and native employee notification. Verify that approved requests produce a shared leave instance and measure delay. |
| Front Office and Break Room | Ordinary group-chat sends need a supported transport. Microsoft's documented application migration permission is scoped to Teams migration. | Confirm actual destination types and consent. Test Teams proactive messages or verified resource-specific consent. An authenticated message-only relay needs a separate owner decision. Verify duplicate protection and ambiguous send behavior. |

Run the tests as separate gates. A messaging or approval blocker can coexist with a successful shift-publishing spike. Capture sanitized response shapes, status codes, pagination and throttling observations, cleanup confirmation, and the owner's go/no-go decision. Use synthetic names and IDs in anything committed.

- [Shift creation](https://learn.microsoft.com/en-us/graph/api/schedule-post-shifts?view=graph-rest-1.0)
- [Shift replacement](https://learn.microsoft.com/en-us/graph/api/shift-put?view=graph-rest-1.0)
- [Time-off collection](https://learn.microsoft.com/en-us/graph/api/schedule-list-timesoff?view=graph-rest-1.0)
- [v1.0 approval deprecation in Microsoft's source documentation](https://github.com/microsoftgraph/microsoft-graph-docs-contrib/blob/main/api-reference/v1.0/includes/approveforuser-application-permission.md)
- [Beta approveForUser](https://learn.microsoft.com/en-us/graph/api/schedulechangerequest-approveforuser?view=graph-rest-beta)
- [Teams chat send permissions](https://learn.microsoft.com/en-us/graph/api/chat-post-messages?view=graph-rest-1.0)
- [Teams resource-specific consent](https://learn.microsoft.com/en-us/microsoftteams/platform/graph-api/rsc/resource-specific-consent)
- [Teams proactive messages](https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/conversations/send-proactive-messages)
