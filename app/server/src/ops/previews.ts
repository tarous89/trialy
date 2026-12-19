// The two prepare-and-confirm pairs of the interface (13.1; Appendix A §2 and §2b). The
// change kinds register themselves with definePreviews in the modules of their areas.
import { beginApproval } from '../previews/tokens.js'
import { define } from '../router/route.js'
import type { Context } from '../router/types.js'
import { notFound } from '../db/errors.js'
import { previewKindInfo, readPreview, confirmPreview, discardPreview, preparePreview, previewWorkspace } from '../previews/core.js'

const inWorkspaceOf = async (context: Context, previewId: unknown, committing = false): Promise<Context> =>
  context.workspaceId ? context : { ...context, workspaceId: await previewWorkspace(context, previewId, committing) }

define({
  read_panel_preview:{scope:'workspace',run:async(c,i)=>{
    const p=await readPreview(c,i.previewId)
    if(!p||!p.current||p.expired||p.discarded||p.consumed||p.principal!==c.caller.principal&&c.caller.channel!=='website')
      return notFound('Review unavailable')
    const {id,digest,kind,operation,shown,expiresAt,family}=p
    const websiteOnly=shown?.websiteOnly===true||!previewKindInfo(kind)?.panel
    return {id,digest,kind,operation,shown,expiresAt,family,websiteOnly,
      reviewUrl:c.platform.origin+'/?workspaceId='+c.workspaceId+'&platformReview='+id}
  }},
  begin_approval: { scope: 'workspace', write: true, run: beginApproval },
  // POST W/previews {operation}
  prepare_change: { scope: 'workspace', write: true, status: 201, run: (context, input) => preparePreview('data', context, input.operation) },
  // POST /api/previews/:previewId/commit {digest, confirmed}
  commit_change: { scope: 'account', write: true, run: async (context, input) => confirmPreview('data', await inWorkspaceOf(context, input.previewId, true), input) },
  // DELETE /api/previews/:previewId
  discard_preview: { scope: 'account', write: true, run: async (context, input) => discardPreview('data', await inWorkspaceOf(context, input.previewId), input) },

  // POST W/organization/previews {operation}
  prepare_workspace_change: { scope: 'workspace', write: true, run: (context, input) => preparePreview('workspace', context, input.operation) },
  // POST W/organization/previews/:previewId/confirm. The panel sends the same call as
  // approve_workspace_change; who may approve what is decided in the preview core (13.2).
  confirm_workspace_change: { scope: 'workspace', write: true, run: (context, input) => confirmPreview('workspace', context, input) },
  approve_workspace_change: { scope: 'workspace', write: true, run: (context, input) => confirmPreview('workspace', context, input) },
  // DELETE W/organization/previews/:previewId
  discard_workspace_preview: { scope: 'workspace', write: true, run: (context, input) => discardPreview('workspace', context, input) },
})
