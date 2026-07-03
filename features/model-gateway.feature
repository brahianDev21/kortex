# Traces to SPEC.md §5.1 (ModelGateway + capability flags), §6 (UsageRecord),
# §13 (Model gateway success criteria), §14 (Testing strategy)

@phase1
Feature: Model gateway and usage accounting
  As the backend
  I want a provider-abstracted gateway with capability flags and usage logging
  So that streaming tool-calling works and spend is tracked per model and agent

  Background:
    Given an onboarded workspace with a connected OpenRouter key

  Scenario: A streaming tool-calling loop runs against the gateway
    Given a model that supports tool calls
    When an agent runs a turn that calls tools
    Then the gateway streams the model response
    And the tool-calling loop executes the requested tools
    And the loop ends when the model returns a final answer

  Scenario: Each turn writes a usage record with tokens and cost
    When an agent completes a model turn
    Then a UsageRecord is written
    And it records the model, the agent profile, tokensIn, tokensOut, and costUsd

  Scenario Outline: Capability flags gate the tool loop
    Given a model whose "supportsTools" flag is "<supportsTools>"
    When an agent needs to use tools
    Then the tool loop is "<behavior>"

    Examples:
      | supportsTools | behavior                                            |
      | true          | driven with tool calls                              |
      | false         | not driven with tool calls, and the user is warned  |

  @security
  Scenario: The gateway uses the decrypted key without exposing it
    When the gateway calls OpenRouter
    Then it uses the decrypted OpenRouter key
    And the key is never logged or returned to the client

  Scenario: The gateway is mockable for deterministic tests
    Given the gateway is configured with a mocked provider
    When an agent runs a turn with a canned tool-call sequence
    Then tool execution, apply, and usage logging run without a live model
