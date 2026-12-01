# Arcadia scheduling development and rollout

The Phase 7 working branch starts from the merged Phase 1 code. The public GitHub repository showed zero open PRs when checked. Phase 2's stable-ID staff table, grant administration and Settings shell are prerequisites to releasing the office editor. Phase 3 owns the eventual department structure. Until then, the calendar's department filter reads the existing Directory profile and override.

## Scope and implementation order

| Requirement | Local implementation and validation | Remaining Phase 7 work or human gate |
|---|---|---|
| Live staff calendar | `approval/schedule.tsx` uses published versions, an Eastern week/month with interval clipping, employee/department filters and today's merged confirmed absences. The staff page links to Teams and labels legacy filing receipts separately. | Verify visibility, staging, and legacy request filing and employee confirmation on a disposable Team. The existing receipt path still files UTC dates and requires a product decision before cutover. |
| Graph input and transport | `integrations/graph.ts` preserves shared/draft intervals, group membership and staged deletion, validates collection pagination and follows same-collection Graph v1.0 continuations. `getShift` verifies publication. Synthetic fixtures cover malformed data, permissions errors, throttling and empty responses. | Verify real schemas, consent and full-collection read limits. Larger schedules that exceed the page cap need an overlap-safe partition verified with Graph. Host schedule and single-request reads have mocked Graph tests. Replacement and live readback remain part of the spike. |
| Recurring schedule and owned shifts | `schedule/planner.ts` checks current shared and draft shifts, published leave, active roster, group membership, and existing post history. The legacy admin preview and writer share the planner. The legacy writer reserves the rule/date before POST and verifies the returned shift by ID. | Advance to effective-dated Eastern rules and explicit exceptions, versioned owned shifts, a per-Team lease, approved update/delete operations, run history and retry review. No assumption of control over Teams-native shifts. |
| Office editor and import | A loopback-only editor saves audited Eastern recurring rules and one-offs to local D1. It supports duplicate, enable/disable, revision checks, local previews, CSV export and read-only SharePoint mapping preview. | Merge Phase 2 and connect its grants, add bulk and exception operations, live group validation, durable import commits and publishing. Departments and mappings depend on the Phase 3 schema or a reviewed interim design. |
| Automatic approval | Graph documentation review identified the API conflict in the [spike record](./spikes/shifts.md). | Resolve v1.0 vs beta with the owner, then implement approval claims, Graph readback and atomic outbox enqueue. Confirm the backlog policy and native confirmation in the test Team before enabling a five-minute job. |
| Daily out-of-office | `schedule/daily-ooo.ts` builds the calendar's daily summary by clipping and merging shared leave. It surfaces unresolved staff. | Add the 08:00 Eastern job, daily and per-destination dedup, persisted summary body, catch-up and independently retried outbox. Select and prove a supported Teams transport. |

The local planner is create-only. It leaves configured v5 UTC pattern clocks and the rolling horizon in place. The Eastern helper rejects nonexistent or ambiguous wall clocks and equal start/end times. The expanded rule migration needs an explicit mapping before Eastern rules become the source of truth. The proposed first horizon is the next Monday–Sunday week, followed by publication of the next calendar month by the 15th after the owner confirms coverage.

## Local checks

Run `npm ci`, `npm run ci`, and `npx wrangler deploy --dry-run --outdir=.wrangler-out`. Use `npm run db:migrate:local` for the local Worker. Start Wrangler with `--local` and the loopback dev bypass per the README. Check `/health`, `/agency/directory`, and `/agency/schedule`. The current integration test command has no integration files. Network flows in Vitest use synthetic responses, with no tenant side effects.

In the 20-employee × 5-weekday fixture, the enabled-pattern preview planned 100 occurrences with four D1 reads (Team, rules with roster, horizon, history), three Graph pages (groups, shifts, confirmed time off), zero profile reads, and zero business writes. The legacy Power Automate design described one group and profile lookup per employee row and one shift lookup per employee/day. At this fixture size that is 20 group reads, 20 profile reads and 100 shift reads, excluding pagination and writes. Production runtime and throttling require the tenant spike.

## Exercise the local office editor

The editor uses the existing local dev session and `admin_users` gate. Its schema stays outside the numbered migration folder until the Phase 2 and Phase 7 migration order is agreed. The preview plans six weeks of authored intent and detects overlaps and invalid Eastern intervals. It uses the local roster and group IDs supplied by the operator. Teams membership and conflicts with published shifts still require the live integration gate.

Use a dedicated local D1 state directory. The following commands create a synthetic staff member and an isolated test administrator. Run them from the repository root.

```sh
arcadia_rule_state=$(mktemp -d)
npx wrangler d1 migrations apply arcadia-ops --local --persist-to "$arcadia_rule_state"
npx wrangler d1 execute arcadia-ops --local --persist-to "$arcadia_rule_state" --file scripts/local/schedule-rules.sql
npx wrangler d1 execute arcadia-ops --local --persist-to "$arcadia_rule_state" --command "
  INSERT OR IGNORE INTO users(email,role) VALUES ('dev@localhost','superadmin');
  INSERT OR IGNORE INTO config(key,value) VALUES ('schedule.team_id','synthetic-team');
  INSERT OR IGNORE INTO directory_profiles(aad_id,display_name,mail,account_enabled,user_type,synced_at)
    VALUES ('example-staff','Example Employee','example@example.test',1,'Member',datetime('now'));"
npm run dev -- --local --persist-to "$arcadia_rule_state" --ip 127.0.0.1 --port 8791 --var DEV_MODE:true
```

In the local Worker, open `/agency/schedule/manage`. Supply a scheduling group ID, set the Eastern hours and effective date, then preview or save. Changing a rule appends a revision and applies it from its effective date. The audit entry records the new revision and refers to the immutable preceding revision. Disabling a rule adds a disabled revision. Checking the one-off option creates a rule for a single date. Skip and replacement exceptions for individual recurring occurrences remain future work.

The SharePoint mapping preview accepts a normalized JSON export. Slot the actual lookup IDs and exact group labels into the format below using a private copy of the export. The preview hashes the submitted text, checks identity, active group membership and weekday name/ID agreement, and reports proposed mappings and UTC clock examples. Raw exports and preview results stay out of D1. Actual import requires an approved, idempotent commit and a parity comparison with the owner's real export.

```json
{
  "weekdayLookup": { "Monday": 7 },
  "groups": [
    { "id": "example-group", "name": "Example Group", "active": true, "members": ["example-staff"] }
  ],
  "rows": [
    {
      "sourceId": "42",
      "claims": "i:0#.f|membership|example@example.test",
      "group": "Example Group",
      "weekdays": [{ "name": "Monday", "lookupId": 7 }],
      "start": "09:00",
      "end": "17:00",
      "active": true
    }
  ]
}
```

## Verify before cutover

1. Finish the Phase 2 prerequisite. Confirm which office delegates may edit versus publish. Confirm the host Team, publish horizon, backlog policy, leave overlap policy, drift handling and notification routing.
2. Run the [integration spike](./spikes/shifts.md) on a disposable Team with explicit test consent. Obtain the owner's go/no-go decision before production use. Resolve approval and messaging independently.
3. Inventory the live Power Automate flows privately. Obtain a private SharePoint export with immutable source row IDs, Claims/UPN, weekday names and lookup IDs, group names, times and active flags. Normalize to unique active Entra IDs and stable Teams group IDs. Review unresolved rows and compare a full legacy and upcoming week to Teams. Review UTC Arcadia patterns and their post history separately. Retain tombstones and verify ownership before any adoption.
4. For future additive database changes, use the existing backup-first manual D1 workflow, then deploy after approval with new writers and sends off. After the final import and reconciliation, freeze SharePoint edits. Disable the corresponding legacy workflow before enabling each replacement. Confirm the old and new Arcadia generators cannot run together. Leave legacy configuration available for an owner-approved rollback.
5. For rollback, pause the affected Arcadia job and reconcile uncertain operations against Graph and transport receipts. Export and reconcile newer Arcadia rules before restoring the legacy generator. Preserve published shifts and approved leave. Escalate missing ownership or ambiguous sends to the owner before replay.

## Legacy unconfirmed publication

A post entry without a verified Graph ID suppresses that rule/date. Review the external audit entry and Shifts for that employee, group and interval. A matching published shift can block future generation without establishing Arcadia ownership. A Team-level lock and a manager workflow to resolve uncertain reservations are required before replacing the legacy generator. The local reservation covers concurrent attempts at the same rule/date, and independent rules still require the Team-level lock before their overlapping windows can be safely reconciled.
