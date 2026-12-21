// Presentation only (gallery cards and previews). What can be installed, and how, always comes
// from list_app_templates; a template missing here falls back to its own description.
export type GalleryEntry = { category: string; summary: string; features: string[] }

const radar = (subject: string, items: string): GalleryEntry => ({
  category: 'Intelligence',
  summary: `Track ${subject} in your space, with sources and events in one place.`,
  features: [
    `Scopes for the ${items} you watch`,
    'Events logged with their sources',
    'Linked to your organizations and programs',
    'Add findings yourself or ask your assistant',
  ],
})

export const catalogGallery: Record<string, GalleryEntry> = {
  'life.cash-runway': { category: 'Finance', summary: 'Cash, burn and runway by program, with what-if scenarios.', features: [
    'One live forecast from spend, people and milestones',
    'Locked yearly budgets with monthly close and variance',
    'Scenarios to compare runway outcomes',
    '12 currencies with monthly rates',
  ] },
  'life.project-oversight': { category: 'Operations', summary: 'Milestones, dependencies, risks and decisions across all programs.', features: [
    'Plan items, slips and gate decisions per program',
    'RAID log for risks, assumptions, issues and dependencies',
    'Monthly updates and leadership reports',
    'Program teams and owners',
  ] },
  'life.investor-crm': { category: 'Finance', summary: 'Run a fundraising round from first contact to signed commitment.', features: [
    'Ranked investor targets and a drag-and-drop pipeline',
    'Round thermometer that counts only signed commitments',
    'Follow-ups, lead and syndicate, offer comparison',
    'Tranches tied to milestones',
  ] },
  'life.contracts': { category: 'Legal', summary: 'One register for CDAs, MSAs, SOWs and every other agreement.', features: [
    'Key dates with notice and expiry alerts',
    'Obligations owed by and to the company',
    'Pre-signature pipeline with drag and drop',
    'Assistant extracts terms with quotes for a person to check',
  ] },
  'life.cro-selection': { category: 'Procurement', summary: 'Choose CROs, CDMOs and labs, from the need to a signed award.', features: [
    'Quick quote or full RFI and RFP selection',
    'Private supplier links, no supplier accounts',
    'Normalised bid grid with blind weighted scoring',
    'Recorded decision, supplier notices and handover',
  ] },
  'life.data-room': { category: 'Business development', summary: 'Prepare, share and track data rooms for financing and partnering.', features: [
    'Standard 9-section biotech index and readiness checklist',
    'Access levels with click-through or signed-CDA entry',
    'Private link per person and engagement tracking',
    'Structured diligence Q&A with approvals',
  ] },
  'life.partnership-tracker': { category: 'Business development', summary: 'Licensing and collaboration deals by asset, from first contact to signature.', features: [
    'One pipeline for in-, out-licensing and co-development',
    'Activities, follow-ups and conferences',
    'Links CDAs, term sheets and data room access',
    'Outreach stays personal: the app never emails partners',
  ] },
  'life.investor-updates': { category: 'Finance', summary: 'Keep your board, investors and shareholders informed.', features: [
    'Recipients in categories with share-class rules',
    'Assistant drafts updates, agendas and recaps',
    'Fact checks and one- or two-step approval',
    'Delivery, read tracking and investor responses',
  ] },
  'life.deal-radar': radar('licensing, partnership and M&A deals', 'deals'),
  'life.funding-radar': radar('financings, IPOs and grants', 'financings'),
  'life.literature-radar': radar('papers, preprints and abstracts', 'publications'),
  'life.market-radar': radar('approvals, launches and pricing', 'products'),
  'life.patent-radar': radar('patent filings, grants and expiries', 'patent families'),
  'life.pipeline-radar': radar('competing assets and phase changes', 'assets'),
  'life.regulatory-radar': radar('guidance and regulatory decisions', 'regulatory items'),
  'life.trial-radar': radar('competing clinical trials', 'trials'),
}

/** The card text: the gallery summary, else the template's first sentence. */
export function gallery(t: { id?: any; name?: any; description?: any }): GalleryEntry {
  return catalogGallery[t.id] ?? { category: 'App template', summary: String(t.description ?? "").split(/(?<=[.!?])\s+/)[0] || String(t.name ?? ""), features: [] }
}
