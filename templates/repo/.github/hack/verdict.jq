# Decides what one pull request needs next. pr_verdict in pr-lib.sh runs it on the answer to facts.graphql, with TRUST_JQ in
# front, and passes: repo default_branch check reviewer reviewer_login fixer guarded max_fix grace_minutes team paused now.
# The first rule that matches wins. A fact that is missing must never lead to "merge".

.data.repository.pullRequest as $pr |
$pr.commits.nodes[0].commit as $commit |
$commit.statusCheckRollup.contexts as $contexts |

# GitHub attaches the label of the repository, and that one can be written Pause or Needs-Human.
def has_label($name): any($pr.labels.nodes[]?; .name | ascii_downcase == $name);
def newest_status($context): [$contexts.nodes[]? | select(.context == $context)] | max_by(.createdAt);

newest_status($check) as $status |
newest_status("hack-merge") as $shown |
# "passed with main <commit>", "testing with main <commit>" or "re-testing with main <commit>"
($status.description // "") as $tested |
def minutes_since_report: ($now - ($status.createdAt | sub("\\.\\d+"; "") | fromdate)) / 60;

# The newest run of each workflow of the team for each event. Its check suite has no conclusion until the last job has ended.
# A run whose jobs were all skipped tested nothing. The workflows of the pipeline report with the status $check. Two files can
# give their workflows the same name, and then only the number in .workflow tells them apart.
([$commit.checkSuites.nodes[]? | select(.workflowRun != null and .conclusion != "SKIPPED") |
    {conclusion} + (.workflowRun | {id: .databaseId, event, workflow, name: (.workflow.name // "a workflow")}) |
    select(.name | startswith("hack-") | not)] |
  group_by([.workflow, .event]) | map(max_by(.id)) | group_by(.workflow) |
  # One concurrency group for push and pull_request leaves a cancelled run on each commit, beside the one that went through.
  map(if any(.conclusion == "SUCCESS") then map(select(.conclusion != "CANCELLED")) else . end) | flatten) as $runs |
[$runs[] | select(.conclusion | IN("FAILURE", "TIMED_OUT")).id] as $failed |
def workflow_with($conclusion): [$runs[] | select(.conclusion == $conclusion).name][0];

# What branch protection requires from other services and does not have yet. A name can come several times: the newest counts,
# and one without a time has not even started.
([$contexts.nodes[]? | select(.isRequired and .checkSuite.workflowRun == null) |
    {name: (.context // .name), result: (.state // .conclusion), time: (.createdAt // .startedAt // "later")}] |
  group_by(.name) | map(max_by(.time) | select(.result | IN("SUCCESS", "NEUTRAL", "SKIPPED") | not) |
    .name + if .result | IN(null, "PENDING", "EXPECTED") then " is running"
      else " failed, and the branch protection requires it" end)) as $missing |

# Markers count only in comments of github-actions: anybody can type one.
[$pr.comments.nodes[]? | select(by_github_actions)] as $posts |
([$posts[] | select(.body | contains("<!-- hack-needs-human sha="))] | last) as $call |
# The attempts of the fix bot since the last call for a person, so whoever takes the label off gives it new ones.
[$posts[] | select((.body | contains("<!-- hack-fix ")) and .createdAt > $call.createdAt).body] as $attempts |

def open_threads: $pr.reviewThreads.nodes[]? | select(.isResolved | not);
# Whoever opened a thread decides: the fix bot works for the team and the reviewer, not for a stranger.
def threads_to_fix: open_threads | select(.comments.nodes[0] | trusted($team));
([$posts[] | select(.body | test("<!-- hack-(fix|needs-human) ")).createdAt] | last) as $last_marker |
# Has the team answered since then? Resolved threads count too, because people answer and resolve in one go.
any($pr.reviewThreads.nodes[]?.comments.nodes[]?;
  .createdAt > $last_marker and .author.__typename != "Bot" and trusted($team)) as $answered |
# When somebody approved this commit. facts.graphql asks only for the reviews of people who can push.
[$pr.latestOpinionatedReviews.nodes[]? |
  select(.state == "APPROVED" and .commit.oid == $pr.headRefOid and
    .author.__typename == "User" and plain(.author.login) != plain($pr.author.login)).submittedAt] as $approvals |
($approvals != []) as $approved |

($pr.headRepository.nameWithOwner != $repo) as $from_fork |
# In an organization every member can open a pull request from a branch of the team, also with read access only.
($pr.author.__typename != "Bot" and ($pr | trusted($team) | not)) as $by_outsider |
# The label of the bots has done its work after a push, an answer or an approval, and when the threads that it was about are
# resolved. One without a call is from a person and stays. So does the one of a fork and of an outsider, else every push would
# call a person for the same pull request again. When fix.sh says that nobody tested the fix, an answer is not enough: after a
# "Thanks" in a thread it would merge, and nobody has looked at it.
($call != null and has_label("needs-human") and ($from_fork or $by_outsider | not) and (
  ($answered and ($call.body | contains("nobody tested the fix") | not)) or
  any($approvals[]; . > $call.createdAt) or
  ($call.body | contains("<!-- hack-needs-human sha=\($pr.headRefOid) -->") | not) or
  (($call.body | test("open review threads|attempts \\(review\\)")) and [threads_to_fix] == [])
)) as $stale_label |

($approved or $reviewer == "none" or any($pr.reviews.nodes[]?;
  if $reviewer == "claude" then by_github_actions and (.body | contains("<!-- hack-review sha=\($pr.headRefOid) -->"))
  else by_reviewer and .commit.oid == $pr.headRefOid end)) as $reviewed |
[$pr.latestOpinionatedReviews.nodes[]? |
  select(.state == "CHANGES_REQUESTED" and .author.__typename != "Bot") | "@" + .author.login] as $objections |

# The first files on the list HK_GUARDED in hack-common.sh. In any letter case, because on most Macs .HACK is .hack.
[$pr.files.nodes[]?.path | select(test($guarded; "i"))][0:3] as $guarded_files |

def fix($what):
  if $fixer == "none" then ["wait", $what + "; the fix bot is off"]
  elif ($attempts | length) >= $max_fix then ["human", "the fix bot used its \($max_fix) attempts (\($what))"]
  else ["fix", $what] end;

# Each rule gives the action, the reason, and true when the queue has to stop at this pull request.
(
  if $pr.state == "MERGED" then ["none", "merged"]
  elif $pr.state != "OPEN" then ["none", "closed"]
  # First of the reasons to leave it alone: the others would replace the status that says why a person was called.
  elif has_label("needs-human") and ($stale_label | not) then ["none", "needs-human"]
  elif $pr.isDraft then ["none", "it is a draft"]
  elif $pr.baseRefName != $default_branch then ["none", "it targets \($pr.baseRefName), so the bots leave it alone"]
  elif has_label("pause") then ["none", "the label pause is set"]
  elif $paused then ["none", "everything is paused, see the board issue"]

  elif $from_fork then ["human", "comes from a fork"]
  elif $by_outsider then ["human", "was opened by someone outside the team"]

  # Before all work for the fix bot: its attempts are counted in the comments, and here some are missing.
  elif $pr.comments.pageInfo.hasPreviousPage then ["human", "has more than 100 comments"]

  # Before the checks: while there is a conflict, GitHub starts no workflow for a push.
  elif $pr.mergeable == "CONFLICTING" then fix("conflict")
  elif $pr.mergeable != "MERGEABLE" then ["wait", "GitHub is still computing whether it can merge"]
  # Right after a push the checks can still be those of the commit before.
  elif $commit.oid != $pr.headRefOid then ["wait", "GitHub is still taking in the last push"]
  elif $pr.reviewThreads.pageInfo.hasNextPage or $contexts.pageInfo.hasNextPage or
    $commit.checkSuites.pageInfo.hasPreviousPage then ["human", "has more than 100 checks or review threads"]

  elif $status.state == "FAILURE" or $failed != [] then
    # After an attempt that pushed nothing fix.sh starts all tests again, so this is a second failure of the same commit.
    if any($attempts[]; contains("<!-- hack-fix sha=\($pr.headRefOid) reason=ci pushed=false -->")) then
      ["human", "ci is still red, and the fix bot found nothing to change"]
    else fix("ci") end
  elif workflow_with("CANCELLED") then ["wait", workflow_with("CANCELLED") + " was cancelled"]

  elif any(threads_to_fix; true) then fix("review")
  elif any(open_threads; true) then ["wait", "a comment by someone outside the team is open: a teammate must resolve it"]
  elif $objections[0] then ["wait", "changes requested by " + $objections[0]]

  elif $status == null then ["ci", $check + " has not started"]
  # That is no fault of the pull request, so nobody has to repair it.
  elif $status.state == "ERROR" then ["ci", "the tests could not be planned"]
  elif $status.state != "SUCCESS" and minutes_since_report > 30 then ["ci", $check + " has stopped reporting"]
  # A merge of another pull request would make this second test worthless, so the queue waits for it.
  elif $status.state != "SUCCESS" then ["wait", $check + " is running", $reviewed and ($tested | startswith("re-testing"))]
  elif workflow_with(null) then ["wait", workflow_with(null) + " is running"]

  elif $reviewed | not then
    if minutes_since_report > $grace_minutes then ["review", "review of \($pr.headRefOid[0:7]) is missing"]
    else ["wait", "review of \($pr.headRefOid[0:7])"] end

  # GitHub holds a workflow back after a push of the fix bot, and only a person can release it. So the bot finishes first.
  elif workflow_with("ACTION_REQUIRED") then
    ["wait", workflow_with("ACTION_REQUIRED") + " waits for approval on the pull request page"]

  # What an app wrote, and what could switch off the tests or mislead an agent, does not merge without a person.
  elif ($approved | not) and $pr.author.__typename == "Bot" then
    ["wait", "a person must approve or merge it: opened by the app " + $pr.author.login]
  elif ($approved | not) and $pr.files.pageInfo.hasNextPage then
    ["wait", "a person must approve or merge it: it changes more than 100 files"]
  elif ($approved | not) and $guarded_files[0] then
    ["wait", "a person must approve or merge it: it changes how the pipeline or the agents work: \($guarded_files | join(", "))"]

  # GitHub would refuse the merge. Not earlier, because until here there can be work for the bots.
  elif $missing[0] then ["wait", $missing[0]]
  elif $pr.reviewDecision == "REVIEW_REQUIRED" then ["wait", "the branch protection asks for an approving review"]

  elif $tested | endswith($pr.baseRef.target.oid) then ["merge", ""]
  else ["retest", "tested with an older " + $default_branch, true] end
) as [$action, $reason, $hold] |

{
  $action, $reason, hold: ($hold // false), $stale_label, $reviewed, attempts: ($attempts | length),
  # For the fix bot, which reads their logs and can start them again.
  failed_runs: ($failed | join(" ")),
  head: $pr.headRefOid, ref: $pr.headRefName, base_tip: $pr.baseRef.target.oid, author: $pr.author.login,
  # What the status hack-merge says now, so that route.sh writes it only when that changes.
  shown: "\($shown.state // "" | ascii_downcase) \($shown.description // "")"
} |
# pr_verdict reads this as one line with separators, and the name of a check or a file can hold any character.
map_values(if type == "string" then gsub("[\u001f\t\r\n]"; " ") else . end)
