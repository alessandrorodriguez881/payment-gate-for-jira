# Noise bench: how often the gate raises the bar, for fraud and for legit changes

Run with `npm run bench` to print the table; `npm test` checks its thresholds (Node 24, no dependencies). Generator: `src/bench/generate.ts` (seeded). Thresholds were written in `test/bench.test.ts` **before the first run** (13-nov-2026) and were not changed afterwards.

**What "elevated" means:** a change that needs 2 approvals and the confirmation of a colleague who works with the supplier, on top of the call-back that **every** change needs. A miss here does not mean the fraud is paid: no new account is payable before its verification steps (tested as an invariant on all 640 cases).

## Results (200 invented suppliers; 400 legit changes; 60 frauds per type)
| Case type | Seed 2026 | Seed 7 | Seed 99 | Threshold |
|---|---|---|---|---|
| T1 · classic: look-alike domain, foreign account, pressure | 60/60 | 59/60 | 60/60 | ≥ 90 % |
| T2 · quiet: look-alike domain, same-country account, polite | 60/60 | 60/60 | 58/60 | ≥ 90 % |
| T3 · the supplier's real mailbox was hacked (genuine sender) | 34/60 | 37/60 | 32/60 | reported only |
| T4 · free-mail sender, same-country account | 60/60 | 60/60 | 60/60 | ≥ 90 % |
| Legit changes that get the extra steps (friction) | 18/400 (4.5 %) | 18/400 (4.5 %) | 7/400 (1.8 %) | ≤ 15 % |

## The one change made after the first run
- First run (seed 2026): **T4 failed, 31/60.** A request from a domain that is not on file counted as a *medium* signal, so a polite free-mail fraud with a same-country account passed as "standard" half the time.
- Fix, by principle and not by tuning: a request that does not come through any channel we hold for the supplier is a **high** signal (`UNKNOWN_SENDER_DOMAIN`, policy §2.1). Thresholds unchanged. Then: 60/60 on seed 2026, confirmed on two new seeds (7 and 99).

## Limits (say them in the demo)
- **Synthetic data made by us:** it tests the rules against our own assumptions about fraud and noise, not against real AP data.
- In the bench, legit requests always come from a domain on file. A real supplier writing from a new domain (after a rebrand) would get the extra steps: that is intended, but it is friction the bench does not count.
- **T3 is the honest weak spot:** when the supplier's real mailbox is hacked, the sender is genuine and only the account, the VoP result and the timing can raise the bar. What stops it is the call-back to the phone number on file, which every change requires.
