// The approval footer's reads and the review page (Appendix A, area "Assistant/widget
// plumbing"): what waits for the person, and their Approve or Decline.
import { define } from '../router/route.js'
import { approveWaitingReview, declineWaitingReview, pendingAppChanges, readWaitingReview, SOURCES, waitingReviews } from '../home/reviews.js'
import { confirmed, known, oneOf, uuid } from '../home/input.js'

const source = (value: unknown) => oneOf(value, '', SOURCES)

define({
  // GET W/organization/pending-app-changes[?appId]
  list_pending_app_changes: {
    scope: 'workspace',
    run: (context, input) => { known(input, ['appId']); return pendingAppChanges(context, input.appId === undefined ? undefined : uuid(input.appId, 'appId')) },
  },

  // GET W/waiting-reviews
  list_waiting_reviews: { scope: 'workspace', run: context => waitingReviews(context) },

  // GET W/waiting-reviews/:source/:reviewId
  read_waiting_review: { scope: 'workspace', run: (context, input) => readWaitingReview(context, source(input.source), uuid(input.reviewId, 'reviewId')) },

  // POST W/waiting-reviews/:source/:reviewId/approve {digest, confirmed}
  approve_waiting_review: {
    scope: 'workspace', write: true,
    run: (context, input) => {
      known(input, ['source', 'reviewId', 'digest', 'confirmed'])
      const from = source(input.source), reviewId = uuid(input.reviewId, 'reviewId')
      confirmed(input.confirmed)
      return approveWaitingReview(context, from, reviewId, input.digest)
    },
  },

  // DELETE W/waiting-reviews/:source/:reviewId
  decline_waiting_review: {
    scope: 'workspace', write: true,
    run: (context, input) => declineWaitingReview(context, source(input.source), uuid(input.reviewId, 'reviewId')),
  },
})
