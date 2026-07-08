# Traces to SPEC.md §13 (Phase 1.5 dashboard), §6, §5.1

@phase1_5
Feature: Usage and model-key dashboard
  As a self-hoster of Kortex
  I want a dashboard that shows my model-key status and my agent-turn spend
  So that I can rotate the OpenRouter key and keep an eye on costs

  Scenario: Replacing the OpenRouter key from the dashboard
    Given a dashboard-ready backend
    When the operator submits a new model key to the dashboard
    Then the dashboard reports the model key is connected
    And the submitted key is not echoed back

  Scenario: Recorded turns appear in the usage summary
    Given a dashboard-ready backend
    And two agent turns have been recorded on different models
    When the operator opens the usage dashboard
    Then the usage totals reflect both recorded turns
    And the per-model breakdown lists both models
    And the per-agent breakdown includes the master agent

  Scenario: A date range narrows the usage summary
    Given a dashboard-ready backend
    And one turn was recorded eight days ago and one was recorded today
    When the operator views the last 7 days on the dashboard
    Then only the recent turn is included in the summary