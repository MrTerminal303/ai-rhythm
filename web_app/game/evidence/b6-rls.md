# B6 — Live RLS + grants evidence (W3 T23 / W5 T22 Step 4)

**Run date:** 2026-11-22. **Project reference and publishable key:** redacted from
repository evidence. The test used a dedicated Supabase test project and a
publishable client key; no service-role key is recorded here. **Test email domain:**
`proton.me` (the suite's `SUPABASE_TEST_EMAIL_DOMAIN` default — the original
`@example.com` is RFC-2606-reserved and Supabase rejects it, fixed in commit
`a71956e`).

## RLS + GRANTS suite (`apps/web/src/auth/rls.test.ts`)

The 6 live cases, run against the real project (`SUPABASE_TEST=1` + the two
`NEXT_PUBLIC_*` env vars; NOT a mocked Supabase):

| # | Case | Result | What it proves |
|---|------|--------|----------------|
| 1 | `runs: unauthenticated select is refused and leaks nothing` | ✓ PASS (609ms) | no anon SELECT grant (PostgREST rejects before RLS) + no row leak |
| 2 | `runs: unauthenticated insert is refused` | ✓ PASS (171ms) | no anon INSERT grant (separate control from the read) |
| 3 | `profiles: unauthenticated select/insert are refused` | ✓ PASS (518ms) | no anon grants on `profiles` |
| 4 | `runs: the owner reads and writes their own history` | ✓ PASS (712ms) | authenticated owner grant + the RLS `user_id = auth.uid()` policy |
| 5 | `runs: another user sees none of the first user's rows and cannot write as them` | ✓ PASS (1105ms) | the RLS policy FILTERS cross-user reads (the grant exists; 200 + 0 rows) + the `WITH CHECK` clause blocks a forged `user_id` write |
| 6 | `profiles: the owner reads their row; another user sees zero rows` | ✓ PASS (934ms) | the `profiles` RLS policy filters to the owner |

**6/6 green.** `vitest run src/auth/rls.test.ts` → `Test Files 1 passed (1)`,
`Tests 6 passed (6)`, exit 0.

### Precondition that had to be fixed on the project
The live project's **Email auth provider** was configured with
**"Enable email confirmation" ON** + **"Enable signups" OFF** at the start of
this run — both of which block the suite's throwaway-account creation
(`signUpUser` needs a working signup that returns `access_token` immediately,
i.e. signups ON + confirmation OFF). The operator set the provider to
**signups ON / confirmation OFF**; the 429 `over_email_send_rate_limit`
(confirmed-email-send window) and the 400 `email_provider_disabled` errors
cleared once that was in place.

## Journey 4 (`e2e/w3-journey-auth.spec.ts`) — D41 ceiling on this box

Journey 4 (guest play → login → signed-in run syncs, guest-era score stays
absent) **cannot complete on this dev box**: it drives a real `/play` run, and
`startRun`'s `waitForFunction(__w2.phase() === "playing", 60s)` times out while
the run has already raced to `"Run complete"` (72/72 notes MISS) — the
documented D41/D43 SwiftShader playback-timing ceiling (the phase transitions
through "playing" too fast for the 60s poll's first check to catch it). This is
the SAME ceiling class as `w4-round` (D41/D43 A1), **not** an RLS defect: the
RLS-relevant behavior (the authenticated REST read-back of `runs` + the guest
zero-touch invariant) is never reached because the guest play step fails first.

- Recorded as **ceiling-recorded** (D41/D43 A1), NOT an RLS failure.
- Journey 4's RLS contract (a guest run touches the cloud ZERO times; a
  signed-in run's score is read back via the test's OWN authenticated REST call)
  is exercised by the same RLS policy the 6 suite cases above certify.
- Unblocks on the D8 hardware PC (per D41/D43).

## Status
- **RLS + grants: ✓ green (6/6 live cases)** — the B6 gate is satisfied.
- **Journey 4: ceiling-recorded (D41/D43 A1)** on this box — the guest-play
  step's playback timing; not an RLS defect, unblocks on D8.

**A mocked-Supabase unit test did NOT satisfy this gate** — all 6 cases ran
against the real dedicated Supabase test project (project identifier redacted).
