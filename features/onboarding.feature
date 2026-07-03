# Traces to SPEC.md §8.1 (First-run onboarding), §9 (Theming), §11.3 (token generation)

@phase1
Feature: First-run onboarding
  As a new Kortex user
  I want a short setup that themes the workspace and connects my model
  So that I can start talking to the master agent immediately

  Background:
    Given a fresh Kortex backend with no workspace yet

  Scenario: A brand-new backend starts un-onboarded
    When I open the app for the first time
    Then I am taken to the onboarding flow
    And the workspace is marked as not onboarded

  Scenario: Choosing a palette stores it on the workspace
    Given I am in the onboarding flow
    When I pick the "Forest" palette
    Then the workspace paletteId is "forest"
    And the app renders using the "Forest" theme tokens

  Scenario Outline: Any of the default palettes can be chosen
    Given I am in the onboarding flow
    When I pick the "<palette>" palette
    Then the workspace paletteId is "<id>"

    Examples:
      | palette  | id       |
      | Graphite | graphite |
      | Paper    | paper    |
      | Forest   | forest   |
      | Sunset   | sunset   |

  Scenario: Connecting an OpenRouter key and default model
    Given I am in the onboarding flow
    When I paste a valid OpenRouter API key
    And I select "anthropic/claude-sonnet-5" as the default model
    Then the key is stored encrypted as a Secret
    And the workspace defaultModel is "anthropic/claude-sonnet-5"

  Scenario: Setup generates the single-user access token
    Given I have picked a palette and connected a model
    When onboarding completes
    Then a single-user access token is generated
    And I am shown how to enter that token in the Android client
    And the workspace is marked as onboarded

  Scenario: An onboarded workspace skips onboarding on next launch
    Given the workspace is already onboarded
    When I open the app
    Then I land on the main page
    And I am not shown the onboarding flow
