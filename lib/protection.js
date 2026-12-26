// Branch protection: what we want, and the request that adds it to what the repository already has.
// GitHub answers with { enabled: true } and with people as objects; a request wants true and names.

const isOn = (setting) => !!setting?.enabled;

// undefined for nothing: such a field is left out of the request.
function namesOnly(people) {
  if (!people) return undefined;
  return {
    users: (people.users || []).map((u) => u.login),
    teams: (people.teams || []).map((t) => t.slug),
    apps: (people.apps || []).map((a) => a.slug),
  };
}

function reviewsRequest(reviews) {
  if (!reviews) return null;
  return {
    dismiss_stale_reviews: !!reviews.dismiss_stale_reviews,
    require_code_owner_reviews: !!reviews.require_code_owner_reviews,
    required_approving_review_count: reviews.required_approving_review_count || 0,
    require_last_push_approval: !!reviews.require_last_push_approval,
    dismissal_restrictions: namesOnly(reviews.dismissal_restrictions),
    bypass_pull_request_allowances: namesOnly(reviews.bypass_pull_request_allowances),
  };
}

// "Any app" is null in an answer and -1 in a request. Our check is a commit status, so no app may own it.
export function buildProtectionBody(protection, check) {
  const others = (protection?.required_status_checks?.checks || []).filter((c) => c.context !== check);
  return {
    required_status_checks: {
      strict: false,
      checks: [...others.map((c) => ({ context: c.context, app_id: c.app_id ?? -1 })), { context: check, app_id: -1 }],
    },
    enforce_admins: true,
    required_pull_request_reviews: reviewsRequest(protection?.required_pull_request_reviews),
    restrictions: namesOnly(protection?.restrictions) || null,
    required_conversation_resolution: true,
    allow_force_pushes: false,
    allow_deletions: false,
    required_linear_history: isOn(protection?.required_linear_history),
    block_creations: isOn(protection?.block_creations),
    lock_branch: isOn(protection?.lock_branch),
    allow_fork_syncing: isOn(protection?.allow_fork_syncing),
  };
}

export function protectionIsWanted(protection, check) {
  const required = protection?.required_status_checks;
  return !!required?.checks?.some((c) => c.context === check && (c.app_id ?? -1) === -1)
    && !required.strict
    && isOn(protection.enforce_admins)
    && isOn(protection.required_conversation_resolution)
    && !isOn(protection.allow_force_pushes)
    && !isOn(protection.allow_deletions);
}
