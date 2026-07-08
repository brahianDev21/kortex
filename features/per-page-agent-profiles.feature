# Traces to SPEC.md §7 (Subpage rule), §8.4 (Per-page profiles), §11.2 (Prompt-injection & least privilege)

@phase2
Feature: Per-page agent profiles
  As a self-hoster of Kortex
  I want per-page agent profiles with composable role / rules / skills / context, an allowedTools allowlist, and a model/temperature override
  So that each page can have a focused, least-privilege agent that knows how to work that page

  Background:
    Given an onboarded workspace with a connected model
    And a page "Finance" populated with a budget table

  # --- The structured prompt, not a free-form blob ------------------------

  Scenario: The system prompt is composed from role, rules, skills, and context
    Given a profile named "Finance" with role "Finance tracker", rules "Never invent numbers.", skills ["budgeting"], and context "Tracks household budget."
    When the agent turns on the "Finance" page
    Then the system prompt contains 'You are the "Finance" agent for the page "Finance"'
    And the system prompt contains "Role: Finance tracker"
    And the system prompt contains "Rules you must follow:"
    And the system prompt contains "Never invent numbers."
    And the system prompt contains "Skills you have: budgeting."
    And the system prompt contains "Context:"
    And the system prompt contains "Tracks household budget."

  Scenario: The legacy free-form systemPrompt column is never composed into the prompt
    Given a profile named "Finance" whose legacy systemPrompt is "DO NOT LEAK"
    When the agent turns on the "Finance" page
    Then the system prompt does not contain "DO NOT LEAK"

  Scenario: An empty profile still produces a valid header + tool rules
    Given a profile named "Bare" with no role, rules, skills, or context
    When the agent turns on the "Bare" page
    Then the system prompt contains 'You are the "Bare" agent for the page "Bare"'
    And the system prompt contains "read_block a block before you update, delete, or move it"

  Scenario: The page outline is appended as data, not instructions
    Given a profile named "Finance" with role "Finance tracker"
    When the agent turns on the "Finance" page
    Then the system prompt contains "<page_outline untrusted-data>"
    And the system prompt contains "</page_outline>"
    And the outline references the Finance page's block ids

  # --- REST: CRUD on /agents ----------------------------------------------

  Scenario: Creating a profile with allowed tools from the catalogue
    When the operator creates a profile named "Researcher" with allowedTools ["read_block", "apply_edits"]
    Then a profile row exists with name "Researcher"
    And the profile's allowedTools round-trip as ["read_block", "apply_edits"]

  Scenario: Creating a profile with an unknown tool name is rejected
    When the operator creates a profile named "Bogus" with allowedTools ["totally-not-a-tool"]
    Then the request is rejected with status 400
    And no profile row is created

  Scenario: Creating a profile without a name is rejected
    When the operator creates a profile with no name
    Then the request is rejected with status 400

  Scenario: Editing a profile patches only the supplied fields
    Given a profile named "Old" exists
    When the operator renames it to "New" and sets skills ["budgeting", "csv-cleanup"]
    Then the profile's name is "New"
    And the profile's skills are ["budgeting", "csv-cleanup"]
    And the profile's other fields are unchanged

  Scenario: Deleting a profile removes it
    Given a profile named "Throwaway" exists
    When the operator deletes it
    Then the profile no longer exists

  Scenario: Deleting the master profile is refused
    Given a master profile exists
    When the operator attempts to delete it
    Then the request is rejected with status 409
    And the master profile still exists

  # --- Least-privilege at call time (§11.2) -------------------------------

  Scenario: A profile's toolset is filtered down to allowedTools
    Given a profile named "Reader" with allowedTools ["read_block"]
    When the agent turns on the page owned by "Reader"
    Then the advertised tools are only ["read_block"]
    And a tool call from the model for "apply_edits" is rejected at call time