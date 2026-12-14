# Clinical evidence precedence — hotfix candidate

1. A valid, attributable clinical Gemini transcript is primary evidence of attendance. A verified transcript may recover a missing appointment, and overrides conflicting attendance while retaining the prior values.
2. Professional attendance and session closure are secondary. Calendar is scheduling evidence only; no new Calendar import may mark attendance. Completed slots are not rescheduled by Calendar.
3. Match by source and stable session IDs; never treat a date alone as record equivalence. Ambiguity is reviewed rather than overwritten. Existing finalized records remain unchanged.
4. No real patient names, content, credentials, payment changes or deletion in this package.
5. Release gates: synthetic regression + existing browser E2E; private backup and restore; compare real source IDs, attendance and drafts privately; review historical ambiguous Calendar imports; verify final records remain unchanged.
6. Remaining separate integration: authenticated Gmail receipt event as the exclusive automatic generation trigger. Existing Drive polling remains in this candidate until a verified delivery channel is available; manual backfill remains explicit. Historical private import/reassignment paths and cross-device conflict handling require separate end-to-end audit before production.
