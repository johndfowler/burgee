# burgee events in OCSF

With `"events": { "format": "ocsf" }` in `burgee.json`, the event sink sends each decision and notice as an Open Cybersecurity Schema Framework (OCSF) record instead of burgee's own schema. Schema version **1.10.0** (https://schema.ocsf.io, read 2026-12-14), class **API Activity** (`class_uid` 6003, category Application Activity, 6), with the `security_control` profile fields. The mapping below is fixed; a test (`packages/proxy/test/ocsf.test.ts`) pins it and fails if any other key appears.

Every record is built from an event that already passed burgee's closed-set check (`packages/proxy/src/event-sink.ts`), so it carries the same labels and numbers as the default format: never a command, path, title, argument, or tool output.

| OCSF field | Value |
| --- | --- |
| `class_uid`, `class_name` | `6003`, `API Activity` |
| `category_uid`, `category_name` | `6`, `Application Activity` |
| `activity_id`, `activity_name` | Tool kind: `read`, `search`, `fetch` → `2` Read; `edit`, `move` → `3` Update; `delete` → `4` Delete; anything else (`execute`, `other`, ...) → `99` with the kind as `activity_name` |
| `type_uid`, `type_name` | `600300 + activity_id`, `API Activity: <activity>` |
| `time`, `time_dt` | The decision's time, milliseconds since 1970 (UTC) and ISO 8601 |
| `severity_id`, `severity` | Tier 1 → `1` Informational; tier 2 → `3` Medium; tier 3 → `4` High; no tier → `0` Unknown |
| `status_id`, `status` | `0`, `Unknown` (the step has not run yet when the decision is made) |
| `action_id`, `disposition_id` | allow → `1` Allowed, `1` Allowed; deny → `2` Denied, `2` Blocked; asked a person and they allowed → `1`, `8` Approved; asked and they refused, cancelled, or an error → `2`, `25` Rejected; asked with no answer recorded → `0` Unknown, `14` Delayed. Notices: `warn` → `3` Observed, `19` Alert; `halt` or `refuse` → `2` Denied, `2` Blocked |
| `action`, `disposition` | The captions of the two IDs above |
| `is_alert` | `true` for a denial and for every notice |
| `metadata` | `version` `1.10.0`; `product` `{ name: "burgee", vendor_name: "burgee", version: <burgee's version> }`; `profiles` `["security_control"]` |
| `api` | `operation`: the tool label burgee already records (a short identifier or the tool kind); `service.name`: `Agent Client Protocol` |
| `actor` | `app_name` `burgee`; `session.uid`: the ACP session id (sanitized, at most 64 characters) |
| `src_endpoint` | `svc_name` `burgee` |
| `attacks` | `{ technique: { uid } }` for each MITRE ATT&CK ID of the step's signals (burgee's own mapping; MITRE has not reviewed it). Absent when there are none |
| `unmapped` | burgee's fields OCSF has no place for: `burgee_type` (`decision` or `notice`), `tier`, `signals`, `decision`, `reason`, `cost`, `spent`, `cap`, `scorer`, `plan`, `person_answer`, `agent_hash`, `action_class`, `rule`; for notices `code` and `notice_action`, and `credential` (1.1, the rotate list class), `turn` and `unresolved` (1.1, the outcome check) |

`include` filters what is sent, in either format: `decisions` (any of `allow`, `forward`, `deny`), `minTier` (1 to 3; a refusal with no tier counts as 3), and `notices` (`false` drops notices).

This maps to AARM R8, telemetry export in a standard schema (conformance mapping, self-assessed; AARM, arXiv 2602.09433). It is an export format, not a claim that any OCSF consumer will treat these records in a particular way.
