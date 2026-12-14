# Clinical evidence precedence — hotfix candidate

1. A valid, attributable clinical Gemini transcript is primary evidence of attendance. A verified transcript may recover a missing appointment, and overrides conflicting attendance while retaining the prior values.
2. Professional attendance and session closure are secondary. Calendar is scheduling evidence only; no new Calendar import may mark attendance. Completed slots are not rescheduled by Calendar.
3. Match by source and stable session IDs; never treat a date alone as record equivalence. Ambiguity is reviewed rather than overwritten. Existing finalized records remain unchanged.
4. No real patient names, content, credentials, payment changes or deletion in this package.
5. Release gates: synthetic regression + existing browser E2E; private backup and restore; compare real source IDs, attendance and drafts privately; review historical ambiguous Calendar imports; verify final records remain unchanged.
6. Automatic generation now requires a verified Gmail delivery from Gemini, with Google DKIM/DMARC and direct Meet notes document URL. The local authenticated browser checks recent delivery mail; it no longer automatically enumerates Drive documents. Manual backfill remains explicit. Gmail read-only consent and an unlocked browser are required; no always-on server or paid service is introduced. Historical private import/reassignment paths and cross-device conflict handling require separate end-to-end audit before production.

7. Historical private patches and legacy automatic identity repair are not executed automatically on boot; explicit recovery remains available. Retired synthetic forced reconciliation is blocked. The current seven-area patient navigation is preserved; version and regression contracts reflect the existing architecture.
