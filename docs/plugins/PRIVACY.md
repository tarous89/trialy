# Privacy policy · Platform section (draft)

**22 December 2026** · [Shared requirements](README.md)

The [published policy](https://trialagents.com/privacy-policy) says it covers TrialAgents Intel, including Intel in ChatGPT and Claude. Platform links to the same page. Both directories need a policy that describes what Platform collects, why, who receives it and how long it is kept. This text is a proposal for the owner to confirm and publish. It is not in force.

## Changes to existing sections

- **Introduction and section 1** · Add TrialAgents Platform, Platform in ChatGPT and Platform in Claude to the products covered.
- **Section 5** · Say that the assistant's provider receives the records, document excerpts, messages and other tool results returned to the conversation.
- **Section 7** · Keep the CTIS source and legal basis limited to Intel. They do not describe contacts that customers add to Platform.

## Proposed section · TrialAgents Platform

> **What we process.** Account and organization details, team membership and permissions. The apps, tables, records and files your team adds, including text extracted from files. Contacts your team records, such as investors, partners and suppliers. Invitations, submissions, messages and emails sent through Platform, with recipients and delivery status. Activity logs showing who changed what, when and through which app or assistant. Requests to external services your team connects.
>
> **Why.** To provide the workspace, apply permissions, send what you ask us to send, keep an audit trail, prevent abuse, enforce plan limits and give support.
>
> **Contacts and recipients.** Your organization decides which people it records or writes to and is responsible for having a lawful reason to do so. We process those details to provide the service to your organization. If you received a message through Platform or think a workspace holds your details, write to contact@trialagents.com. We will pass the request to the organization concerned or act on it where the law requires us to.
>
> **ChatGPT and Claude.** When you connect an assistant, it receives the workspace data returned by the tools you use, within your permissions and the limits you or your organization set. Its provider handles that data under its own terms. Platform receives the inputs sent to its tools. It does not request your full chat history.
>
> **Service providers.** Hosting, email delivery and payment providers process data for us. External services your team connects receive the data in the requests your team permits.
>
> **How long we keep it.** Workspace content stays until your team removes it or the workspace is deleted. Archived tables and fields and the data needed to undo a merge are kept for 90 days. A deleted workspace and its activity log are removed after 90 days. Activity logs are otherwise kept while the workspace exists.
>
> **What not to add.** Do not add patient information, passwords, API keys, payment card details or government IDs to records, files or conversations.

## Owner to confirm before publication

| Point | Why it is open |
|---|---|
| Roles | The text treats the customer as controller of its workspace content. Confirm this with counsel and that a data processing agreement is available. |
| Providers and region | The code uses Resend for email and Stripe for payment. Confirm the hosting provider, region and full list for the production Platform. |
| Retention | Ninety days is decision D11. Confirm that deleting a workspace, its files, sent emails and backups follows it in production. |
| Removal requests | Confirm who handles a request from a person named in a customer's workspace, and how. |
