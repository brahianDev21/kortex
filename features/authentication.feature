# Traces to SPEC.md §11.3 (Authentication), §4 (Auth decision), §5 (Architecture)

@phase1 @security
Feature: Single-user token authentication
  As a self-hoster whose backend may be exposed to a network
  I want every request gated by a single-user token
  So that only I can reach my workspace, keys, and agents

  Background:
    Given an onboarded backend with a generated access token

  Scenario: A valid token is accepted on REST requests
    When a client calls a REST endpoint with the valid access token
    Then the request is authorized
    And the response contains the requested data

  Scenario: A valid token is accepted on the WebSocket handshake
    When a client opens a WebSocket connection with the valid access token
    Then the handshake succeeds
    And the client can stream agent chat

  Scenario Outline: Requests without a valid token are rejected everywhere
    When a client calls "<route>" with "<token>"
    Then the request is rejected as unauthorized
    And no workspace data is returned

    Examples:
      | route            | token          |
      | GET /pages       | no token       |
      | GET /pages       | an invalid token |
      | POST /chat       | no token       |
      | WS /agent-stream | an invalid token |
      | GET /secrets     | no token       |

  Scenario: The access token is never stored in plaintext
    Given an access token was generated at setup
    When I inspect how the token is persisted server-side
    Then only a hashed form of the token is stored
    And the plaintext token cannot be read back from storage

  Scenario: The backend binds to localhost by default
    Given the operator has not opted into network exposure
    When the backend starts
    Then it listens only on localhost

  Scenario: Network exposure is an explicit opt-in
    Given the operator opts into network exposure
    When the backend starts
    Then it listens on the configured network interface
    And the access token remains required on every request
