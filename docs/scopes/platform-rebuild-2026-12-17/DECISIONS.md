# Platform rebuild — decisions

One dated entry per owner answer, per deviation from [TECHNICAL_SCOPE.md](TECHNICAL_SCOPE.md) and per resolved "verify" item. Newest at the bottom. The builder appends; nobody rewrites an earlier entry — a changed decision gets a new entry that names the one it replaces.

## Owner answers, 18 December 2026

Answers to the fourteen questions of SCOPE.md section 15. "Owner's words" are quoted as given.

| # | Question | Owner's words | Recorded decision |
|---|---|---|---|
| D1 | Connection addresses for ChatGPT and Claude | "yup move to mcp.trialagents" | Endpoints `https://mcp.trialagents.com/platform/claude` and `/platform/chatgpt`; both plugins republished; old addresses retired at cutover. |
| D2 | Two-step sign-in and verified email in the shared account | "add verified emails only for now" | Add email verification to the shared TrialAgents account (a change in `intel_agent_app`, its own reviewed pull request). No two-step sign-in; the two-step settings screen is removed from the interface. |
| D3 | Drop per-app assistant commands | "agree" | Removed. Assistants use the record tools on the app's tables. |
| D4 | Text recognition for scanned documents | "lets rely on the assistants doing text recognitition, include a note in the error message prompting assistant to run OCR and store the file as text" | No recognition on the server. Reading the text of a scanned file returns `text_unavailable` with guidance to recognise the text and store it; a `store_text` action saves it, marked as recognised by that assistant. |
| D5 | External accounts in ChatGPT and Claude | "agree" | Website only in the first release. |
| D6 | Catalog apps approved for launch in their newest form | "all 16" | All 16 switched-on apps are seeded in their v2 form. |
| D7 | Do the eight Radars stay without scheduled scans | "yes" | Read together with D6: the eight Radars stay, as table apps without scans or alerts; their descriptions are reworded so they do not promise digests. |
| D8 | Calculated columns | "there are no existing users or tables that we need to keep. but new platform should support calculated columns" | Supported. Design chosen by the scope's author on that basis, **for the owner to confirm**: the database evaluates every calculated column; the JavaScript entered in the unchanged field editor is limited to a defined subset that compiles to SQL (TECHNICAL_SCOPE.md 6.5). Alternative if refused: full JavaScript in an interpreter on the server, values stored on save. |
| D9 | Where the rebuild is developed | "main" | Developed on `main` through pull requests. Consequence: before the first change to the interface source, the owner switches off automatic deploys of the current service or confirms it may stop working (TECHNICAL_SCOPE.md 3.1). |
| D10 | Billing | "agree" | Shared Stripe set-up; the Subscription page keeps its appearance. |
| D11 | Retention | "90 days for all" | 90 days for restoring archived tables, columns and merged rows, and 90 days before a deleted workspace and its log are removed. |
| D12 | Build only the access model of 19 November 2026 | "agree" | Yes. No per-column rules, tracker-tab restrictions or workflow rows. |
| D13 | Remove the code lab and app functions | "agree" | Removed with automations. |
| D14 | Shared documents stay readable by the recipient until the share ends | "ok" | Kept; the sharing review says so. |

Also stated by the owner on 18 December 2026: there are no existing users or tables that need to be kept.

## Owner answers, 18 December 2026 (second round)

| # | Subject | Owner's words | Recorded decision |
|---|---|---|---|
| D15 | Verified email (replaces D2) | "not approved. no need for email verification for now" | The shared TrialAgents account is not changed: no email verification and no two-step sign-in. D2 is withdrawn. Inside the Platform an address grants access only with proof the Platform already has a mechanism for: the one-time exchange code, entered once per account and address, or the emailed link of an app share (TECHNICAL_SCOPE.md 5.2, 17.1, 17.2). |
| D16 | Current service during the rebuild (completes D9) | "fine to stop working , not public yet." | The current service may stop working while the rebuild lands on `main`. No step to protect it is required. The builder still does not suspend or delete it; that stays with the owner. |

| D17 | Calculated-columns design (confirms D8) | "calculated columns design is fine" | Confirmed: the database evaluates every calculated column; the field editor accepts the JavaScript subset of TECHNICAL_SCOPE.md 6.5. No interpreter on the server. |

## Builder entries

None yet.
