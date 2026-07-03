# Traces to SPEC.md §7 (Subpage rule), §6 (Page entity), §8.3 (Pages & subpages)

@phase1 @agent
Feature: Page tree and subpage ownership
  As a user building out a workspace
  I want pages and subpages organized as a tree
  So that structure stays clear and each area has the right agent

  Background:
    Given an onboarded workspace with a connected model
    And a page "Finance" owned by the "Finance" agent

  Scenario: Creating a top-level page
    When I create a page "Projects"
    Then "Projects" exists with no parent
    And it appears at the top level of the page tree

  Scenario: Creating a subpage links it to its parent
    When I create a subpage "Invoices" under "Finance"
    Then "Invoices" has parentId equal to the id of "Finance"
    And "Invoices" appears nested under "Finance" in the tree

  Scenario: Subpage creation triggers the ownership question
    When I ask the Finance agent to create a subpage "Invoices"
    Then the Finance agent asks whether it should own the subpage or spawn a new profile for it

  Scenario: The parent agent keeps ownership of the subpage
    Given the Finance agent asked the ownership question for "Invoices"
    When I answer that the Finance agent should own it
    Then "Invoices" agentProfileId equals the Finance agent profile
    And no new agent profile is created

  Scenario: A new agent profile is spawned for the subpage
    Given the Finance agent asked the ownership question for "Invoices"
    When I answer that a new agent should own it
    Then a new agent profile is created for "Invoices"
    And "Invoices" agentProfileId equals the new profile
