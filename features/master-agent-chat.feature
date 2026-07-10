# Traces to SPEC.md §2 (Reactive not proactive), §7 (Master agent), §8.2 (Main page),
# §8.3 (Floating assistant agent labeling)

@phase1 @agent
Feature: Master agent chat and routing
  As a user on the main page
  I want a master agent that answers me and routes to page agents
  So that I can just talk and have the right agent do the work

  Background:
    Given an onboarded workspace with a connected model
    And a page "Finance" owned by the "Finance" agent

  Scenario: The master agent answers a general question
    When I ask the master agent a general question on the main page
    Then the master agent responds directly
    And a UsageRecord is written for the master agent

  Scenario: The master agent routes a request to a page agent
    When I ask the master agent to "add a row to my Finance budget"
    Then the master agent invokes the Finance agent
    And the Finance agent performs the edit on the "Finance" page

  Scenario: The master agent creates a new page
    When I ask the master agent to "create a page called gym"
    Then a new page titled "gym" exists at the top level of the page tree
    And the master agent's reply confirms the page was created

  Scenario: The floating assistant labels which agent is active
    Given I have opened the page "Finance"
    When I expand the floating assistant
    Then it labels the active agent as "Finance agent"

  Scenario: Agents are reactive, never proactive
    Given I have not sent any request
    When time passes and no user request is made
    Then no LLM call is made
    And no UsageRecord is created
    And no background or scheduled agent run occurs

  Scenario: Every model turn is attributable to a user request
    When any agent makes a model call
    Then that call can be traced back to a user request in the session
