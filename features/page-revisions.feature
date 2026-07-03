# Traces to SPEC.md §6 (PageRevision + revision storage), §7.2 (History),
# §8.3 (Revision history / trash UI), §13 (History/trash success criteria)

@phase1 @history
Feature: Page history and trash
  As a user whose documents are edited by agents
  I want reverse-diff revision history and a trash
  So that I can see what changed, undo it, and recover deleted pages

  Background:
    Given an onboarded workspace with a connected model
    And a page "Budget" with existing content

  Scenario: Each applied edit writes a reverse-diff revision
    When the agent applies an edit to "Budget"
    Then a PageRevision is written for "Budget"
    And the revision stores a reverse diff, not a full snapshot
    And the revision records author "agent" and a one-line summary

  Scenario: User edits are also recorded with author "user"
    When the user edits "Budget" directly
    Then a PageRevision is written with author "user"

  Scenario: A prior version reconstructs by walking reverse diffs from the live head
    Given "Budget" has three recorded revisions
    When I request the version from two edits ago
    Then it is reconstructed by applying reverse diffs backward from the live content
    And the reconstructed content matches what "Budget" contained at that time

  Scenario: Undo restores the previous version
    Given the agent just changed "Budget"
    When I choose undo from revision history
    Then "Budget" is restored to its content before that change

  Scenario: Revisions older than 30 days are pruned from the oldest tail
    Given "Budget" has revisions older and newer than 30 days
    When the revision-pruning job runs
    Then revisions older than 30 days are removed
    And every version within the last 30 days still reconstructs correctly

  Scenario: A soft-deleted page goes to trash and is recoverable
    When I delete the page "Budget"
    Then "Budget" has a deletedAt timestamp
    And "Budget" no longer appears in the page tree
    And "Budget" appears in trash
    When I restore "Budget" from trash
    Then "Budget" reappears in the page tree with its content intact
