# Privacy policy and terms · TrialAgents Platform

**23 December 2026** · [Shared requirements](README.md)

Platform has its own [privacy policy](https://platform.trialagents.com/privacy) and [terms](https://platform.trialagents.com/terms), like Outsource, Fundraise, Feasibility and CTIS. The text is in [platform-information.ts](../../app/shared/platform-information.ts), next to the about, connector guide and support pages. The policy at trialagents.com covers TrialAgents Intel only and stays as it is.

Change the policy in the same pull request as the behavior it describes, and update its date.

## Differences from the draft of 22 December 2026

| Point | Draft | Published | Reason |
|---|---|---|---|
| Deleted workspaces | Removed with their activity log after 90 days | Email us to delete a workspace or an account | The product has no workspace deletion yet. Ninety days applies to archived tables and fields and to merge data ([retention](../../app/server/src/database/retention.ts)). |
| Hosting | Not named | Render in Frankfurt, recovery window of up to seven days | Same database service and wording as the policies of the other products. |
| People who open a shared page | Not covered | What is recorded about opens, views, downloads and answers | [Recipient pages](../../app/server/src/exchange/recipient.ts) record it. |

## Owner to confirm

| Point | Why |
|---|---|
| Roles | The policy says the customer organization is responsible for its workspace content and Atlas Consulting processes it on its behalf, as Fundraise does. Confirm with counsel, and that a data processing agreement is available on request. |
| Requests from people named in a workspace | Decide who answers "Remove my details" emails and deletion requests, and how. |
